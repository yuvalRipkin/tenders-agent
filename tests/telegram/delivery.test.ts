import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SqliteSaver } from '@langchain/langgraph-checkpoint-sqlite';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Businesses } from '../../src/chat/businesses.ts';
import { createLogger } from '../../src/log.ts';
import type { Business } from '../../src/profile.ts';
import { openDatabase } from '../../src/store/database.ts';
import { Store } from '../../src/store/store.ts';
import { TelegramBot } from '../../src/telegram/bot.ts';
import { ReportDelivery } from '../../src/telegram/delivery.ts';
import { runMessenger } from '../../src/telegram/messenger.ts';
import { FakeModel, plan } from '../helpers/model.ts';
import { FakeTelegram } from '../helpers/telegram.ts';

/** The fixed question of the agent when it did not understand. */
const MEANING = /^(?:לא הבנתי למה הכוונה|I did not understand)/;

const ME = 42;
const BUSINESSES: [Business, ...Business[]] = [{ name: 'פי', file: 'p.json', profile: { id: 'p', goal: 'מטרה', description: 'תיאור', exclusions: [] } }];
const NOW = new Date('2026-12-26T05:00:00Z');
const REPORT = '## מכרזים מתאימים (1)\n\n### מערכת סודית\n- [לעמוד הרשמי](https://mr.gov.il/ilgstorefront/he/p/1)';
const LONG = Array.from({ length: 3 }, (_, i) => `### מכרז ${i}\n- ${'א'.repeat(1_800)}\n- ${'ב'.repeat(1_800)}`).join('\n\n');

let dir: string;
let open: Database.Database[];
let telegram: FakeTelegram;
let store: Store;
let db: Database.Database;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'delivery-'));
  telegram = new FakeTelegram();
  db = openDatabase(path.join(dir, 'agent.sqlite'));
  open = [db];
  store = new Store(db);
});
afterEach(() => {
  open.forEach((d) => d.close());
  rmSync(dir, { recursive: true });
});

function finishRun(id: string, report: string | null, at = NOW) {
  store.runs.startRun(id, 'p', at);
  db.prepare(`UPDATE runs SET status = 'completed', finished_at = ?, report = ? WHERE id = ?`).run(at.toISOString(), report, id);
}

/** Over the same files each time, as a new process would open them. */
function deps(now = NOW) {
  const checkpointer = SqliteSaver.fromConnString(path.join(dir, 'checkpoints.sqlite'));
  open.push(checkpointer.db);
  return {
    store, checkpointer, now: () => now, sleep: () => Promise.resolve(),
    bot: new TelegramBot({ token: FakeTelegram.token, chatId: ME }, telegram.fetch),
    log: createLogger({ write: () => undefined }),
    reminders: 'ask' as const,
    businesses: BUSINESSES,
  };
}
const delivery = (now?: Date) => new ReportDelivery(deps(now));

describe('ReportDelivery', () => {
  it('names the business when there are several, and tells whose report was approved', async () => {
    const businesses = [...BUSINESSES, { name: 'קיו <b>', file: 'q.json', profile: { ...BUSINESSES[0].profile, id: 'q' } }];
    const approved: string[] = [];
    const several = new ReportDelivery({ ...deps(), businesses }, (profileId) => { approved.push(profileId); });
    finishRun('r1', REPORT);
    finishRun('r2', REPORT);
    db.prepare(`UPDATE runs SET profile_id = 'q' WHERE id = 'r2'`).run();
    await several.advance();
    expect(telegram.texts[0]).toContain('דוח מכרזים חדש עבור פי מוכן');
    expect(telegram.texts[1]).toContain('עבור קיו &lt;b&gt; מוכן');
    await several.press(telegram.press('skip:r1', ME));
    expect(approved).toEqual([]);
    await several.press(telegram.press('send:r2', ME));
    expect(approved).toEqual(['q']);
    expect(telegram.texts[2]).toMatch(/^<b>קיו &lt;b&gt;<\/b>\n\n<b>מכרזים מתאימים/);
  });

  it('asks first, and shows nothing of the report before the answer', async () => {
    finishRun('r1', REPORT);
    await delivery().advance();
    await delivery().advance();
    expect(telegram.texts).toEqual(['דוח מכרזים חדש מוכן, ובו מכרז אחד. לשלוח אותו לכאן?']);
    expect(telegram.calls[0]?.reply_markup?.inline_keyboard[0]?.map((b) => b.callback_data)).toEqual(['send:r1', 'skip:r1']);
  });

  it('sends an approved report once, also when the button is pressed again', async () => {
    finishRun('r1', REPORT);
    await delivery().advance();
    await delivery().press(telegram.press('send:r1', ME));
    await delivery().press(telegram.press('send:r1', ME));
    await delivery().advance();
    expect(telegram.texts).toHaveLength(2);
    expect(telegram.texts[1]).toContain('מערכת סודית');
    expect(telegram.calls.find((c) => c.method === 'editMessageText')).toMatchObject({ message_id: 7, chat_id: ME });
  });

  it('never sends a report that was declined', async () => {
    finishRun('r1', REPORT);
    await delivery().advance();
    await delivery().press(telegram.press('skip:r1', ME));
    await delivery().press(telegram.press('send:r1', ME));
    await delivery().advance();
    expect(telegram.texts).toHaveLength(1);
  });

  it('ignores an answer from another chat, and one about an unknown report', async () => {
    finishRun('r1', REPORT);
    await delivery().advance();
    await delivery().press(telegram.press('send:r1', 666));
    await delivery().press(telegram.press('send:other', ME));
    await delivery().press(telegram.press('garbage', ME));
    await delivery().press(telegram.write('send:r1', ME));
    expect(telegram.texts).toHaveLength(1);
  });

  it('goes on with the first message that was not sent, after a failure', async () => {
    finishRun('r1', LONG);
    await delivery().advance();
    // The confirmation, the edited question and the first message pass, and the second message fails.
    telegram.failures.push(null, null, null, FakeTelegram.refusal(500));
    await delivery().press(telegram.press('send:r1', ME));
    expect(telegram.texts).toHaveLength(2);
    await delivery().advance();
    const parts = telegram.texts.slice(1);
    expect(parts).toHaveLength(3);
    expect(new Set(parts).size).toBe(3);
  });

  // LangGraph saves the end of a step in two writes. These fail the second one, as a full disk would.
  it.each([
    ['yes, then no', ['send:r1', 'skip:r1'], 4],
    ['no, then yes', ['skip:r1', 'send:r1'], 1],
  ])('keeps the first answer when its step could not be saved: %s', async (_, presses, texts) => {
    finishRun('r1', LONG);
    await delivery().advance();
    const broken = deps();
    broken.checkpointer.put = () => Promise.reject(new Error('disk full'));
    await new ReportDelivery(broken).press(telegram.press(presses[0] ?? '', ME));
    await delivery().press(telegram.press(presses[1] ?? '', ME));
    await delivery().advance();
    await delivery().advance();
    expect(telegram.texts).toHaveLength(texts);
  });

  it.each([1, 2, 3, 4, 5, 6])('finishes a delivery whose save number %i failed', async (failing) => {
    finishRun('r1', LONG);
    const flaky = deps();
    const put = flaky.checkpointer.put.bind(flaky.checkpointer);
    let saves = 0;
    flaky.checkpointer.put = (...args) => {
      saves += 1;
      return saves === failing ? Promise.reject(new Error('disk full')) : put(...args);
    };
    const reports = new ReportDelivery(flaky);
    await reports.advance();
    await reports.advance();
    await reports.press(telegram.press('send:r1', ME));
    await reports.advance();
    await reports.advance();
    expect(saves).toBeGreaterThan(failing);
    const parts = telegram.texts.filter((t) => !t.includes('לשלוח אותו'));
    expect(new Set(parts).size).toBe(3);
  });

  it('says when tenders were left undecided, also when there is no report', async () => {
    finishRun('r1', REPORT);
    finishRun('r2', null);
    db.prepare(`UPDATE runs SET metrics = '{"undecided":30}'`).run();
    await delivery().advance();
    await delivery().press(telegram.press('send:r1', ME));
    await delivery().press(telegram.press('send:r2', ME));
    expect(telegram.texts).toHaveLength(4);
    expect(telegram.texts[2]).toMatch(/30 מכרזים לא הוכרעו[^]*מערכת סודית/);
    expect(telegram.texts[3]).toMatch(/30 מכרזים לא הוכרעו/);
  });

  it('asks again when the question could not be sent', async () => {
    finishRun('r1', REPORT);
    telegram.failures.push(FakeTelegram.refusal(502));
    await delivery().advance();
    expect(telegram.texts).toEqual([]);
    await delivery().advance();
    expect(telegram.texts).toHaveLength(1);
  });

  it('leaves out runs with no report, and reports from before Telegram was set up', async () => {
    finishRun('empty', null);
    finishRun('old', REPORT, new Date('2026-12-23T05:00:00Z'));
    await delivery().advance();
    expect(telegram.calls).toEqual([]);
  });
});

describe('runMessenger', () => {
  class Stopped extends Error {}
  const model = new FakeModel();
  const conversation = () => new Businesses(BUSINESSES, {
    store, connect: model.connect, now: () => NOW, log: createLogger({ write: () => undefined }),
  });

  it('answers a message between two looks at the reports', async () => {
    model.answers.push(plan({ ask_back: 'meaning' }));
    telegram.write('hmm ok then', ME);
    store.days.saveDayChecks([{ day: '2026-12-25', result: 'ok' }], NOW);
    const bot = new TelegramBot({ token: FakeTelegram.token, chatId: ME }, (input, init) =>
      telegram.texts.length > 0 ? Promise.reject(new TypeError('stop')) : telegram.fetch(input, init));
    const done = runMessenger({ ...deps(), conversation: conversation(), bot, sleep: () => Promise.reject(new Stopped()) });
    await expect(done).rejects.toBeInstanceOf(Stopped);
    expect(telegram.texts).toEqual([expect.stringMatching(MEANING)]);
  });

  it('ends at a handover, after the answer it is working on, and tells Telegram what it handled', async () => {
    const handingOver = new AbortController();
    const asked: { offset: number; timeout: number }[] = [];
    const bot = new TelegramBot({ token: FakeTelegram.token, chatId: ME }, (input, init) => {
      if ((input as string).endsWith('getUpdates')) asked.push(JSON.parse(init?.body as string) as (typeof asked)[number]);
      if ((input as string).endsWith('sendChatAction')) handingOver.abort();
      return telegram.fetch(input, init);
    });
    model.answers.push(plan({ ask_back: 'meaning' }));
    telegram.write('hmm ok then', ME);
    store.days.saveDayChecks([{ day: '2026-12-25', result: 'ok' }], NOW);
    await runMessenger({ ...deps(), conversation: conversation(), bot, handOver: handingOver.signal });
    expect(telegram.texts).toEqual([expect.stringMatching(MEANING)]);
    expect(asked.map(({ timeout }) => timeout)).toEqual([50, 0]);
    expect(asked[1]!.offset).toBeGreaterThan(0);
  });

  it('stops waiting for Telegram at a handover', async () => {
    const handingOver = new AbortController();
    store.days.saveDayChecks([{ day: '2026-12-25', result: 'ok' }], NOW);
    const bot = new TelegramBot({ token: FakeTelegram.token, chatId: ME }, (_, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('stopped')));
      handingOver.abort();
    }));
    await runMessenger({ ...deps(), conversation: conversation(), bot, handOver: handingOver.signal, sleep: () => Promise.reject(new Stopped()) });
  });

  it('asks Telegram again for an answer that could not be saved', async () => {
    finishRun('r1', REPORT);
    await delivery().advance();
    telegram.press('send:r1', ME);
    const save = store.runs.saveReportAnswer.bind(store.runs);
    store.runs.saveReportAnswer = () => { throw new Error('disk full'); };
    const waits: number[] = [];
    await expect(runMessenger({
      ...deps(),
      conversation: conversation(),
      now: () => { if (telegram.texts.length > 1) throw new Stopped(); return NOW; },
      sleep: (ms) => {
        waits.push(ms);
        if (waits.length === 2) store.runs.saveReportAnswer = save;
        return waits.length > 2 ? Promise.reject(new Stopped()) : Promise.resolve();
      },
      bot: new TelegramBot({ token: FakeTelegram.token, chatId: ME }, (input, init) =>
        telegram.texts.length > 1 && (input as string).endsWith('getUpdates')
          ? Promise.reject(new TypeError('stop')) : telegram.fetch(input, init)),
    })).rejects.toBeInstanceOf(Stopped);
    expect(telegram.texts).toHaveLength(2);
    expect(telegram.texts[1]).toContain('מערכת סודית');
  });

  it('alerts, asks, and sends after a yes, and goes on when Telegram does not answer', async () => {
    let polls = 0;
    const all = deps(new Date('2026-12-26T09:00:00Z'));
    const waits: number[] = [];
    const fetcher: typeof fetch = async (input, init) => {
      if ((input as string).endsWith('getUpdates')) {
        polls += 1;
        if (polls === 1) telegram.press('send:r1', ME);
        if (polls === 2) return FakeTelegram.refusal(429, 60);
        if (polls === 3) return Promise.reject(new TypeError('fetch failed'));
        if (polls > 4) return new Promise(() => undefined);
      }
      return telegram.fetch(input, init);
    };
    finishRun('r1', REPORT);
    store.days.saveDayChecks([{ day: '2026-12-25', result: 'ok' }], NOW);
    const done = runMessenger({
      ...all,
      conversation: conversation(),
      bot: new TelegramBot({ token: FakeTelegram.token, chatId: ME }, fetcher),
      sleep: (ms) => {
        waits.push(ms);
        return waits.length === 2 ? Promise.reject(new Stopped()) : Promise.resolve();
      },
    });
    await expect(done).rejects.toBeInstanceOf(Stopped);
    expect(waits).toEqual([60_000, 60_000]);
    expect(telegram.texts).toHaveLength(3);
    expect(telegram.texts[0]).toContain('26/12/2026');
    expect(telegram.texts[1]).toContain('לשלוח אותו לכאן?');
    expect(telegram.texts[2]).toContain('מערכת סודית');
  });
});
