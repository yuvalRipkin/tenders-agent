import { dueReminders, isTimeToRemind, reminderEntries } from '../daily/reminders.ts';
import { MOST_REMINDERS, renderReminder } from '../graph/report.ts';
import { TelegramError, BETWEEN_MESSAGES_MS, type Update } from './bot.ts';
import type { DeliveryDeps } from './delivery.ts';
import { reminderNotice, toMessages } from './text.ts';

/** `ask`: a person approves each reminder. `automatic`: it goes out by itself. See SECURITY.md. */
export type ReminderMode = 'ask' | 'automatic';

export function readReminderMode(env: Record<string, string | undefined> = process.env): ReminderMode {
  const mode = env['TELEGRAM_REMINDERS'] || 'ask';
  if (mode !== 'ask' && mode !== 'automatic') throw new Error(`TELEGRAM_REMINDERS must be ask or automatic, not ${mode}`);
  return mode;
}

export interface ReminderSettings {
  mode: ReminderMode;
  /** Only tenders that were judged for this profile. */
  profileId: string;
}

type Deps = Pick<DeliveryDeps, 'bot' | 'store' | 'now' | 'sleep' | 'log'>;

/**
 * Reminds of tenders that close soon, from reports that a person approved. A batch is one message,
 * and is saved before anything is sent. When Telegram got a message but its answer was lost, that
 * message arrives twice.
 */
export class DeadlineReminders {
  readonly #deps: Deps;
  readonly #settings: ReminderSettings;
  /** What was sent but could not be saved, for example on a full disk, must not be sent every minute. */
  readonly #done = new Set<string>();

  constructor(deps: Deps, settings: ReminderSettings) {
    this.#deps = deps;
    this.#settings = settings;
  }

  /** Makes the reminders that are due, and goes on with those that could not be sent. */
  async advance(): Promise<void> {
    const { store, now, sleep, log } = this.#deps;
    const isTime = isTimeToRemind(store, now());
    if (isTime) {
      const due = dueReminders(store, this.#settings.profileId, now());
      for (let i = 0; i < due.length; i += MOST_REMINDERS) store.reminders.createReminderBatch(due.slice(i, i + MOST_REMINDERS), now());
    }
    for (const { id, askedAt, approved } of store.reminders.openReminderBatches()) {
      const mayGo = approved === true || (this.#settings.mode === 'automatic' && isTime);
      if (!mayGo && !(isTime && askedAt === null)) continue;
      try {
        await (mayGo ? this.#send(id) : this.#ask(id));
      } catch (err) {
        log.warn({ err }, 'could not send a reminder, trying again soon');
        // Telegram asked to wait, so the others wait for the next call too.
        if (err instanceof TelegramError && err.retryAfterMs) return;
      }
      await sleep(BETWEEN_MESSAGES_MS);
    }
  }

  /**
   * Handles a press on a button of a reminder. False when the press is about something else. Throws
   * only when the answer could not be saved. When sending fails, `advance` goes on with it.
   */
  async press({ callback_query: query }: Update): Promise<boolean> {
    const { bot, store, now, log } = this.#deps;
    const [, answer, digits] = /^remind:(send|skip):(\d{1,15})$/.exec(query?.data ?? '') ?? [];
    if (!query || !digits) return false;
    // Only the chat that got the question may answer it.
    if (query.message?.chat.id !== bot.chatId) return true;
    const id = Number(digits);
    const approved = answer === 'send';
    const count = reminderEntries(store, this.#settings.profileId, id, now()).length;
    const isNew = store.reminders.answerReminderBatch(id, approved, now());
    if (isNew) log.info({ approved }, 'the reminder was answered');
    try {
      await bot.answerPress(query.id, isNew ? 'התקבל' : 'כבר טופל');
      if (isNew) {
        const result = !approved ? 'לא תישלח תזכורת.' : count > 0 ? 'התזכורת אושרה לשליחה.' : 'אין מה לשלוח: המכרזים נסגרו, השתנו, או נכללו בתזכורת חדשה יותר.';
        await bot.edit(query.message.message_id, result);
      }
    } catch (err) {
      log.warn({ err }, 'could not show that the answer arrived');
    }
    if (!isNew || !approved) return true;
    try {
      await this.#send(id);
    } catch (err) {
      log.warn({ err }, 'could not send a reminder, trying again soon');
    }
    return true;
  }

  async #ask(id: number): Promise<void> {
    const { bot, store, now } = this.#deps;
    const count = reminderEntries(store, this.#settings.profileId, id, now()).length;
    if (count === 0) return store.reminders.closeReminderBatch(id, [], now());
    await this.#once(`ask ${id}`, () =>
      bot.send(reminderNotice(count), [
        { text: 'לשלוח', data: `remind:send:${id}` },
        { text: 'לא לשלוח', data: `remind:skip:${id}` },
      ]),
    );
    store.reminders.reminderBatchAsked(id, now());
  }

  /** Reads the answer from the database again, so that nothing goes out against it. */
  async #send(id: number): Promise<void> {
    const { bot, store, now, log } = this.#deps;
    const batch = store.reminders.getReminderBatch(id);
    const mayGo = batch?.approved ?? this.#settings.mode === 'automatic';
    if (!batch || !mayGo || batch.closedAt !== null) throw new Error('No approved reminder to send');
    const entries = reminderEntries(store, this.#settings.profileId, id, now());
    if (entries.length > 0) {
      await this.#once(`send ${id}`, async () => {
        for (const message of toMessages(renderReminder(entries, store.tenders.lastSync()))) await bot.send(message);
        log.info({ tenders: entries.length }, 'reminder sent');
      });
    }
    store.reminders.closeReminderBatch(id, entries.map((e) => e.tender.publicationNumber), now());
  }

  async #once(key: string, send: () => Promise<unknown>): Promise<void> {
    if (this.#done.has(key)) return;
    await send();
    this.#done.add(key);
  }
}
