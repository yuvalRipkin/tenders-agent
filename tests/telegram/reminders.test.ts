import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createLogger } from '../../src/log.ts';
import { loadBusinesses, loadProfile, type Business, type Profile } from '../../src/profile.ts';
import { openDatabase } from '../../src/store/database.ts';
import type { RunMetrics } from '../../src/store/runs.ts';
import { Store } from '../../src/store/store.ts';
import { TelegramBot } from '../../src/telegram/bot.ts';
import { DeadlineReminders, readReminderMode, type ReminderMode } from '../../src/telegram/reminders.ts';
import type { Decision } from '../../src/tender/judgment.ts';
import type { Tender } from '../../src/tender/tender.ts';
import { FakeTelegram } from '../helpers/telegram.ts';
import { tender } from '../helpers/tenders.ts';

const ME = 42;
const PROFILE = loadProfile('profiles/software.json');
/** 12:00 in Israel, in winter. */
const DEADLINE = '2027-01-10T10:00:00.000Z';

let db: Database.Database;
let store: Store;
let telegram: FakeTelegram;
beforeEach(() => {
  db = openDatabase(':memory:');
  store = new Store(db);
  telegram = new FakeTelegram();
});
afterEach(() => db.close());

/** The morning sync of a day, which reads a whole list. */
function sync(day: string, tenders: Tender[]) {
  const at = new Date(`${day}T04:15:00Z`);
  const id = store.tenders.startSync(at);
  store.tenders.saveList(tenders, true, at);
  store.tenders.finishSync(id, { status: 'completed', error: null, metrics: { complete: true } as never }, new Date(`${day}T04:25:00Z`));
}

/** A run on that day that decided on these tenders, and what the person answered about its report. */
function report(day: string, tenders: Tender[], options: { approved?: boolean | null; verdict?: Decision['verdict']; updates?: Tender[]; profile?: Profile } = {}) {
  const { approved = true, verdict = 'match', updates = [], profile = PROFILE } = options;
  const runId = `run-${day}`;
  const at = new Date(`${day}T04:30:00Z`);
  store.runs.startRun(runId, profile.id, at);
  store.runs.completeRun({
    runId, profile, at, tenders, evaluated: [], investigated: [], updates: updates.map((t) => ({ tender: t, before: t })), metrics: {} as RunMetrics, report: 'דוח',
    decisions: tenders.map(({ publicationNumber }) => ({
      publicationNumber, verdict, score: 80, confidence: 0.9, reason: 'סיבה', decidedBy: 'evaluate', seen: 'x',
    })),
  });
  if (approved !== null) store.runs.saveReportAnswer(runId, approved, at);
}

const SOFTWARE = loadBusinesses('profiles/software.json');
const reminders = (now: string, mode: ReminderMode = 'automatic', businesses: readonly Business[] = SOFTWARE) =>
  new DeadlineReminders({
    store, businesses, now: () => new Date(now), sleep: () => Promise.resolve(), log: createLogger({ write: () => undefined }),
    bot: new TelegramBot({ token: FakeTelegram.token, chatId: ME }, telegram.fetch),
  }, mode);

/** Every hour of these days, with a sync each morning, as the server would. */
async function live(days: string[], tenders: Tender[], mode?: ReminderMode): Promise<string[]> {
  const sentAt: string[] = [];
  for (const day of days) {
    sync(day, tenders);
    for (let hour = 0; hour < 24; hour += 1) {
      const at = `${day}T${String(hour).padStart(2, '0')}:30:00Z`;
      const before = telegram.texts.length;
      await reminders(at, mode).advance();
      if (telegram.texts.length > before) sentAt.push(at);
    }
  }
  return sentAt;
}
const daysOf = (month: string, from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => `${month}-${String(from + i).padStart(2, '0')}`);

describe('reminders that go out by themselves', () => {
  it('come for each business that knows the tender, with its name', async () => {
    const closing = tender('1', { deadline: DEADLINE });
    const both = loadBusinesses('profiles/software.json,profiles/training.json');
    sync('2026-12-26', [closing]);
    report('2026-12-26', [closing]);
    report('2026-12-27', [closing], { profile: both[1]!.profile });
    sync('2027-01-03', [closing]);
    await reminders('2027-01-03T09:00:00Z', 'automatic', both).advance();
    await reminders('2027-01-03T09:01:00Z', 'automatic', both).advance();
    expect(telegram.texts.map((text) => text.split('\n')[0])).toEqual(['<b>תוכנה</b>', '<b>הדרכה</b>']);
  });

  it('are asked for by the name of the business, and stop when it left the setting', async () => {
    const closing = tender('1', { deadline: DEADLINE });
    const both = loadBusinesses('profiles/software.json,profiles/training.json');
    sync('2026-12-26', [closing]);
    report('2026-12-26', [closing], { profile: both[1]!.profile });
    sync('2027-01-03', [closing]);
    await reminders('2027-01-03T09:00:00Z', 'ask', both).advance();
    expect(telegram.texts).toEqual(['הדרכה: מכרז אחד מדוח שאישרת נסגר בקרוב. לשלוח תזכורת לכאן?']);
    await reminders('2027-01-03T10:00:00Z', 'ask').press(telegram.press('remind:send:1', ME));
    expect(telegram.texts).toHaveLength(1);
    expect(telegram.calls.at(-1)?.text).toContain('אין מה לשלוח');
  });

  it('come 7 and 2 days before the deadline, in the morning, and never again', async () => {
    const closing = tender('1', { deadline: DEADLINE });
    sync('2026-12-26', [closing]);
    report('2026-12-26', [closing]);
    expect(await live(daysOf('2027-01', 1, 12), [closing])).toEqual(['2027-01-03T06:30:00Z', '2027-01-08T06:30:00Z']);
    expect(telegram.texts[0]).toContain('נסגר בעוד 7 ימים: 10.01.2027, 12:00');
    expect(telegram.texts[1]).toContain('נסגר בעוד יומיים');
    expect(telegram.texts[1]).toContain(`<a href="${closing.url}">לעמוד הרשמי</a>`);
  });

  it('keep Israel time when the clocks change', async () => {
    // 12:00 in Israel, in summer time, which starts on 2027-03-26.
    const closing = tender('1', { deadline: '2027-03-28T09:00:00.000Z' });
    sync('2027-03-01', [closing]);
    report('2027-03-01', [closing]);
    expect(await live(daysOf('2027-03', 20, 28), [closing])).toEqual(['2027-03-21T06:30:00Z', '2027-03-26T05:30:00Z']);
    expect(telegram.texts[1]).toContain('נסגר בעוד יומיים: 28.03.2027, 12:00');
  });

  it('are only about tenders in a report that was approved', async () => {
    const [declined, unanswered, rejected] = ['1', '2', '3'].map((n) => tender(n, { deadline: DEADLINE }));
    const all = [declined!, unanswered!, rejected!];
    sync('2026-12-26', all);
    report('2026-12-26', [declined!], { approved: false });
    report('2026-12-27', [unanswered!], { approved: null });
    report('2026-12-28', [rejected!], { verdict: 'reject' });
    expect(await live(daysOf('2027-01', 3, 10), all)).toEqual([]);
  });

  it('leave out a tender that the person called not relevant, but not one that another agent did', async () => {
    const all = ['1', '2'].map((n) => tender(n, { deadline: DEADLINE }));
    sync('2026-12-26', all);
    report('2026-12-26', all);
    const opinion = { profileId: PROFILE.id, note: null };
    store.feedback.addFeedback({ ...opinion, publicationNumber: '1', relevant: true, source: 'person' }, new Date());
    store.feedback.addFeedback({ ...opinion, publicationNumber: '1', relevant: false, source: 'person' }, new Date());
    store.feedback.addFeedback({ ...opinion, publicationNumber: '2', relevant: false, source: 'agent' }, new Date());
    await live(['2027-01-03'], all);
    expect(telegram.texts).toHaveLength(1);
    expect(telegram.texts[0]).toContain('מערכת 2');
    expect(telegram.texts[0]).not.toContain('מערכת 1');
  });

  it('follow a deadline that moved, and say what it was', async () => {
    sync('2026-12-26', [tender('1', { deadline: DEADLINE })]);
    report('2026-12-26', [tender('1', { deadline: DEADLINE })]);
    await live(['2027-01-03'], [tender('1', { deadline: DEADLINE })]);
    const moved = tender('1', { deadline: '2027-01-20T10:00:00.000Z' });
    expect(await live(daysOf('2027-01', 4, 20), [moved])).toEqual(['2027-01-13T06:30:00Z', '2027-01-18T06:30:00Z']);
    expect(telegram.texts[1]).toContain('קודם: 10.01.2027, 12:00');
    expect(telegram.texts[2]).not.toContain('קודם');
  });

  it('stop when the tender left the list of open tenders', async () => {
    sync('2026-12-26', [tender('1', { deadline: DEADLINE })]);
    report('2026-12-26', [tender('1', { deadline: DEADLINE })]);
    expect(await live(daysOf('2027-01', 3, 10), [tender('2')])).toEqual([]);
  });

  it('do not come on the day of the approval, but do on the day of the deadline', async () => {
    const closing = tender('1', { deadline: '2026-12-27T10:00:00.000Z' });
    sync('2026-12-26', [closing]);
    report('2026-12-26', [closing]);
    expect(await live(daysOf('2026-12', 26, 27), [closing])).toEqual(['2026-12-27T06:30:00Z']);
    expect(telegram.texts[0]).toContain('נסגר היום');
  });

  it('wait for the sync of the day, and without one until the site closes', async () => {
    const closing = tender('1', { deadline: DEADLINE });
    sync('2026-12-26', [closing]);
    report('2026-12-26', [closing]);
    await reminders('2027-01-03T08:30:00Z').advance();
    expect(telegram.texts).toEqual([]);
    await reminders('2027-01-03T08:46:00Z').advance();
    expect(telegram.texts).toHaveLength(1);
    expect(telegram.texts[0]).toContain('המכרזים נקראו מהאתר ב-26.12.2026');
  });

  it('are tried again after a failure, and not sent again when saving fails', async () => {
    const closing = tender('1', { deadline: DEADLINE });
    sync('2026-12-26', [closing]);
    report('2026-12-26', [closing]);
    telegram.failures.push(FakeTelegram.refusal(502));
    const running = reminders('2027-01-03T09:00:00Z');
    await running.advance();
    expect(telegram.texts).toEqual([]);
    store.reminders.closeReminderBatch = () => { throw new Error('disk full'); };
    await running.advance();
    await running.advance();
    expect(telegram.texts).toHaveLength(1);
  });

  it('fit in one message each, also with many tenders, long titles and moved deadlines', async () => {
    const all = Array.from({ length: 9 }, (_, i) =>
      tender(String(100 + i), { deadline: DEADLINE, title: 'a.b/<'.repeat(200), publisher: 'a.b/<'.repeat(300) }));
    sync('2026-12-26', all);
    report('2026-12-26', all, { verdict: 'unclear' });
    await reminders('2027-01-03T09:00:00Z').advance();
    expect(telegram.texts).toHaveLength(2);
    expect(telegram.texts[0]).toContain('8 מכרזים');
    expect(telegram.texts[0]).toContain('סומן בדוח: כדאי לבדוק');
    expect(telegram.texts[0]).not.toContain('b/<');
    expect(telegram.texts[1]).toContain('מכרז אחד');
    await live(['2027-01-04'], all.map((t) => ({ ...t, deadline: '2027-01-09T10:00:00.000Z' })));
    expect(telegram.texts).toHaveLength(4);
    expect(telegram.texts[2]?.match(/קודם/g)).toHaveLength(8);
  });

  it('come again when a deadline moves back, because the last one named another', async () => {
    const at = (deadline: string) => [tender('1', { deadline })];
    sync('2026-12-26', at(DEADLINE));
    report('2026-12-26', at(DEADLINE));
    await live(['2027-01-08'], at(DEADLINE));
    await live(['2027-01-09'], at('2027-01-11T10:00:00.000Z'));
    await live(['2027-01-10'], at(DEADLINE));
    expect(telegram.texts).toHaveLength(3);
    expect(telegram.texts[2]).toMatch(/נסגר היום[^]*קודם: 11\.01\.2027/);
  });

  it('are only for the current profile', async () => {
    const closing = [tender('1', { deadline: DEADLINE })];
    sync('2026-12-26', closing);
    report('2026-12-26', closing);
    await reminders('2027-01-03T09:00:00Z', 'automatic', loadBusinesses('profiles/training.json')).advance();
    expect(telegram.texts).toEqual([]);
  });

  it('count an approved report that showed the tender because it changed', async () => {
    const closing = [tender('1', { deadline: DEADLINE })];
    sync('2026-12-26', closing);
    report('2026-12-26', closing, { approved: null });
    report('2026-12-27', [], { updates: closing });
    expect(await live(['2027-01-03'], closing)).toEqual(['2027-01-03T06:30:00Z']);
  });

  it('wait when Telegram asks to, and become questions when the setting changes', async () => {
    const all = Array.from({ length: 9 }, (_, i) => tender(String(100 + i), { deadline: DEADLINE }));
    sync('2026-12-26', all);
    report('2026-12-26', all);
    telegram.failures.push(FakeTelegram.refusal(429, 30));
    await reminders('2027-01-03T09:00:00Z').advance();
    expect(telegram.calls).toEqual([]);
    await reminders('2027-01-03T09:01:00Z', 'ask').advance();
    expect(telegram.texts).toHaveLength(2);
    expect(telegram.texts.every((t) => t.includes('לשלוח תזכורת לכאן?'))).toBe(true);
  });
});

describe('reminders that wait for a person', () => {
  const closing = [tender('1', { deadline: DEADLINE }), tender('2', { deadline: DEADLINE })];
  beforeEach(() => {
    sync('2026-12-26', closing);
    report('2026-12-26', closing);
  });

  it('ask once with only a number, and go out once after a yes', async () => {
    expect(await live(daysOf('2027-01', 3, 4), closing, 'ask')).toEqual(['2027-01-03T06:30:00Z']);
    expect(telegram.texts).toEqual(['2 מכרזים מדוחות שאישרת נסגרים בקרוב. לשלוח תזכורת לכאן?']);
    const later = reminders('2027-01-04T20:00:00Z', 'ask');
    expect(await later.press(telegram.press('remind:send:1', ME))).toBe(true);
    await later.press(telegram.press('remind:send:1', ME));
    await later.press(telegram.press('remind:skip:1', ME));
    await reminders('2027-01-05T09:00:00Z', 'ask').advance();
    expect(telegram.texts).toHaveLength(2);
    expect(telegram.texts[1]).toContain('נסגר בעוד 6 ימים');
  });

  it('are not sent after a no, and the last call asks again', async () => {
    await live(['2027-01-03'], closing, 'ask');
    await reminders('2027-01-03T10:00:00Z', 'ask').press(telegram.press('remind:skip:1', ME));
    await reminders('2027-01-03T10:00:00Z', 'ask').press(telegram.press('remind:send:1', ME));
    expect(await live(daysOf('2027-01', 4, 9), closing, 'ask')).toEqual(['2027-01-08T06:30:00Z']);
    expect(telegram.texts).toHaveLength(2);
    expect(telegram.texts[1]).toContain('לשלוח תזכורת לכאן?');
  });

  it('go out later when sending failed after the yes', async () => {
    await live(['2027-01-03'], closing, 'ask');
    telegram.failures.push(null, null, FakeTelegram.refusal(502));
    await reminders('2027-01-03T10:00:00Z', 'ask').press(telegram.press('remind:send:1', ME));
    expect(telegram.texts).toHaveLength(1);
    await reminders('2027-01-03T10:01:00Z', 'ask').advance();
    expect(telegram.texts).toHaveLength(2);
  });

  it('are tried again at night after an evening yes', async () => {
    await live(['2027-01-08'], closing, 'ask');
    telegram.failures.push(null, null, FakeTelegram.refusal(502));
    await reminders('2027-01-09T19:30:00Z', 'ask').press(telegram.press('remind:send:1', ME));
    await reminders('2027-01-09T19:31:00Z', 'ask').advance();
    expect(telegram.texts[1]).toContain('נסגר מחר');
  });

  it('go out once when both questions about a deadline are answered', async () => {
    await live(['2027-01-03', '2027-01-08'], closing, 'ask');
    for (const id of [1, 2]) await reminders('2027-01-08T10:00:00Z', 'ask').press(telegram.press(`remind:send:${id}`, ME));
    expect(telegram.texts).toHaveLength(3);
  });

  it('do not say that a tender closed when a newer question is about it', async () => {
    await live(['2027-01-03', '2027-01-08'], closing, 'ask');
    await reminders('2027-01-08T10:00:00Z', 'ask').press(telegram.press('remind:send:1', ME));
    expect(telegram.texts).toHaveLength(2);
    expect(telegram.calls.at(-1)?.text).toContain('או נכללו בתזכורת חדשה יותר');
  });

  it('ask again when a tender was missing for a day', async () => {
    await live(['2027-01-08'], closing, 'ask');
    sync('2027-01-09', [tender('3')]);
    await reminders('2027-01-09T09:00:00Z', 'ask').press(telegram.press('remind:send:1', ME));
    expect(await live(['2027-01-10'], closing, 'ask')).toEqual(['2027-01-10T06:30:00Z']);
  });

  it('leave out what closed since the question', async () => {
    await live(['2027-01-03'], closing, 'ask');
    sync('2027-01-04', [closing[1]!]);
    await reminders('2027-01-04T09:00:00Z', 'ask').press(telegram.press('remind:send:1', ME));
    expect(telegram.texts[1]).toContain('תזכורת: מכרז אחד נסגר בקרוב');
  });

  it('say so when nothing is left to remind of', async () => {
    await live(['2027-01-03'], closing, 'ask');
    await reminders('2027-01-11T09:00:00Z', 'ask').press(telegram.press('remind:send:1', ME));
    expect(telegram.texts).toHaveLength(1);
    expect(telegram.calls.at(-1)).toMatchObject({ method: 'editMessageText', text: 'אין מה לשלוח: המכרזים נסגרו, השתנו, או נכללו בתזכורת חדשה יותר.' });
  });

  it('ignore another chat, an unknown reminder and other buttons', async () => {
    await live(['2027-01-03'], closing, 'ask');
    const running = reminders('2027-01-03T10:00:00Z', 'ask');
    expect(await running.press(telegram.press('remind:send:1', 666))).toBe(true);
    expect(await running.press(telegram.press('remind:send:9', ME))).toBe(true);
    expect(await running.press(telegram.press('send:run-1', ME))).toBe(false);
    expect(await running.press(telegram.write('remind:send:1', ME))).toBe(false);
    expect(telegram.texts).toHaveLength(1);
  });
});

describe('readReminderMode', () => {
  it('asks unless it was set to automatic, and refuses anything else', () => {
    expect(readReminderMode({})).toBe('ask');
    expect(readReminderMode({ TELEGRAM_REMINDERS: '' })).toBe('ask');
    expect(readReminderMode({ TELEGRAM_REMINDERS: 'automatic' })).toBe('automatic');
    expect(() => readReminderMode({ TELEGRAM_REMINDERS: 'yes' })).toThrow('ask or automatic');
  });
});
