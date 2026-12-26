import { DayWatch } from '../daily/day-check.ts';
import { TelegramError, type Update } from './bot.ts';
import { nameAmong } from '../profile.ts';
import { TelegramChat, type TelegramChatDeps } from './chat.ts';
import { ReportDelivery, type DeliveryDeps } from './delivery.ts';
import { DeadlineReminders, type ReminderMode } from './reminders.ts';
import { alertText } from './text.ts';

/** How long Telegram holds a request when nobody presses a button. The rest is looked at in between. */
const WAIT_SECONDS = 50;
const FIRST_PAUSE_MS = 30_000;
/** An update that cannot be saved is asked for again, but it must not block the ones after it. */
const MOST_TRIES = 5;
const LONGEST_PAUSE_MS = 10 * 60_000;

/**
 * Runs beside the daily schedule, until `handOver`. It alerts about days without a finished run,
 * asks for approval of new reports, reminds of deadlines, waits for the answers, and passes messages to
 * the conversation.
 *
 * All updates are read here, because only one program at a time may ask Telegram for those of a bot.
 */
export async function runMessenger(
  { conversation, handOver, ...deps }: DeliveryDeps & {
    reminders: ReminderMode;
    conversation: TelegramChatDeps['conversation'];
    /** Ends the work after the message that is answered now. */
    handOver?: AbortSignal;
  },
): Promise<void> {
  const { bot, store, businesses, now, sleep, log } = deps;
  const chat = new TelegramChat({ bot, conversation, sleep, log });
  const delivery = new ReportDelivery(deps, (profileId) => { chat.choose(profileId); });
  const reminders = new DeadlineReminders(deps, deps.reminders);
  const days = new DayWatch(store, businesses.map(({ profile }) => profile.id), async (problems) => {
    await bot.send(alertText(problems, (profileId) => nameAmong(businesses, profileId)));
    log.info({ problems }, 'alert sent');
  });
  const attempt = async (what: string, work: () => Promise<void>) => {
    try {
      await work();
    } catch (err) {
      log.warn({ err }, `could not ${what}, trying again soon`);
    }
  };
  let offset = 0;
  let tries = 0;
  let pause = FIRST_PAUSE_MS;
  while (!handOver?.aborted) {
    await attempt('check the daily runs', () => days.check(now()));
    await attempt('look for reports', () => delivery.advance());
    await attempt('remind of deadlines', () => reminders.advance());

    await attempt('send answers', () => chat.advance());
    if (handOver?.aborted) break;

    let updates: Update[];
    try {
      updates = await bot.updates(offset, ['callback_query', 'message'], WAIT_SECONDS, handOver);
      pause = FIRST_PAUSE_MS;
    } catch (err) {
      if (handOver?.aborted) break;
      log.warn({ err }, 'could not ask Telegram for answers');
      await sleep(Math.max(pause, (err instanceof TelegramError && err.retryAfterMs) || 0));
      pause = Math.min(pause * 2, LONGEST_PAUSE_MS);
      continue;
    }
    for (const update of updates) {
      try {
        if (!(await reminders.press(update))) await delivery.press(update);
        await chat.receive(update);
      } catch (err) {
        log.warn({ err }, 'could not handle an update');
        tries += 1;
        if (tries < MOST_TRIES) {
          // Telegram keeps the update until a higher offset is asked for.
          await sleep(FIRST_PAUSE_MS);
          break;
        }
      }
      tries = 0;
      offset = update.update_id + 1;
    }
  }
  // Tells Telegram what was handled, so that the next container does not get it again.
  if (offset > 0) await attempt('confirm the last updates', async () => void (await bot.updates(offset, ['callback_query', 'message'], 0)));
}
