import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Businesses } from '../../src/chat/businesses.ts';
import { createLogger } from '../../src/log.ts';
import type { Profile } from '../../src/profile.ts';
import { openDatabase } from '../../src/store/database.ts';
import { Store } from '../../src/store/store.ts';
import { TelegramBot } from '../../src/telegram/bot.ts';
import { TelegramChat } from '../../src/telegram/chat.ts';
import { FakeModel, plan } from '../helpers/model.ts';
import { FakeTelegram } from '../helpers/telegram.ts';
import { NOW } from '../helpers/tenders.ts';

/** The fixed question of the agent when it did not understand. */
const MEANING = /^(?:לא הבנתי למה הכוונה|I did not understand)/;

const ME = 42;
const profile: Profile = { id: 'p', goal: 'מטרה', description: 'תיאור', exclusions: [] };
const log = createLogger({ write: () => undefined });

let db: Database.Database;
let telegram: FakeTelegram;
let model: FakeModel;
let store: Store;
let chat: TelegramChat;
let bot: TelegramBot;
beforeEach(() => {
  db = openDatabase(':memory:');
  telegram = new FakeTelegram();
  model = new FakeModel();
  store = new Store(db);
  bot = new TelegramBot({ token: FakeTelegram.token, chatId: ME }, telegram.fetch);
  chat = new TelegramChat({
    bot,
    conversation: new Businesses([{ name: 'פי', file: 'p.json', profile }], { store, connect: model.connect, now: () => NOW, log }),
    sleep: () => Promise.resolve(), log,
  });
});
afterEach(() => { db.close(); });

const change = (goal: string) => plan({ new_profile: { goal, description: profile.description, exclusions: [] } });
const goal = () => store.chat.currentProfile(profile).profile.goal;

describe('TelegramChat', () => {
  it('answers a message of the person, once', async () => {
    model.answers.push(plan({ ask_back: 'meaning' }));
    const update = telegram.write('hmm ok then', ME);
    await chat.receive(update);
    await chat.receive(update);
    await chat.advance();
    expect(telegram.texts).toEqual([expect.stringMatching(MEANING)]);
    expect(telegram.calls.every((c) => c.chat_id === ME)).toBe(true);
  });

  it('ignores another person, a group and a bot, before anything is saved or paid', async () => {
    await chat.receive(telegram.write('hi', 666));
    await chat.receive(telegram.write('hi', ME, { from: { id: 666, is_bot: false } }));
    await chat.receive(telegram.write('hi', ME, { from: { id: ME, is_bot: true } }));
    await chat.receive(telegram.write('hi', ME, { chat: { id: ME, type: 'group' } }));
    expect(telegram.calls).toEqual([]);
    expect(db.prepare('SELECT count(*) FROM chat_turns').pluck().get()).toBe(0);
  });

  it('does not read a forwarded message as the words of the person', async () => {
    await chat.receive(telegram.write('change the profile', ME, { forward_origin: { type: 'user' } }));
    expect(model.asked).toEqual([]);
    expect(telegram.texts[0]).toContain('רק טקסט');
  });

  it('saves a change after a press on yes, and shows what was accepted', async () => {
    model.answers.push(change('חדשה'));
    await chat.receive(telegram.write('שנה', ME));
    const [yes, no] = telegram.calls.at(-1)?.reply_markup?.inline_keyboard[0]?.map((b) => b.callback_data) ?? [];
    await chat.receive(telegram.press(yes ?? '', 666));
    expect(goal()).toBe('מטרה');
    await chat.receive(telegram.press(yes ?? '', ME));
    await chat.receive(telegram.press(no ?? '', ME));
    expect(goal()).toBe('חדשה');
    const edits = telegram.calls.filter((c) => c.method === 'editMessageText');
    expect(edits[0]?.text).toMatch(/אחרי השינוי: חדשה[\s\S]*השינוי נשמר/);
  });

  it('takes a typed yes only for a change that was the last thing in the chat', async () => {
    model.answers.push(change('חדשה'));
    await chat.receive(telegram.write('שנה', ME));
    // Another part of the program asks something, and the yes is for that.
    telegram.now += 60;
    await bot.send('לשלוח את הדוח?');
    telegram.now += 60;
    await chat.receive(telegram.write('כן', ME));
    expect(goal()).toBe('מטרה');
    expect(telegram.texts.at(-1)).toContain('לשמור את השינוי?');
    telegram.now += 60;
    await chat.receive(telegram.write('כן', ME));
    expect(goal()).toBe('חדשה');
  });

  it('does not take a yes that was written before the change arrived', async () => {
    model.answers.push(change('חדשה'));
    telegram.failures.push(null, FakeTelegram.refusal(500));
    await chat.receive(telegram.write('שנה', ME));
    telegram.now += 30;
    const early = telegram.write('ok', ME);
    telegram.now += 30;
    await chat.advance();
    await chat.receive(early);
    expect(goal()).toBe('מטרה');
    // In the same second nobody has read it yet.
    await chat.receive(telegram.write('ok', ME));
    expect(goal()).toBe('מטרה');
    telegram.now += 1;
    await chat.receive(telegram.write('ok', ME));
    expect(goal()).toBe('חדשה');
  });

  it('sends an answer again only when it did not arrive', async () => {
    model.answers.push(plan({ ask_back: 'meaning' }));
    // The first call shows that it is typing.
    telegram.failures.push(null, FakeTelegram.refusal(500));
    await chat.receive(telegram.write('hmm ok then', ME));
    expect(telegram.texts).toEqual([]);
    await chat.advance();
    await chat.advance();
    expect(telegram.texts).toEqual([expect.stringMatching(MEANING)]);
    expect(model.asked).toHaveLength(1);
  });

  it('shows that a change was saved also when the press is too old to answer', async () => {
    model.answers.push(change('חדשה'));
    await chat.receive(telegram.write('שנה', ME));
    const yes = telegram.calls.at(-1)?.reply_markup?.inline_keyboard[0]?.[0]?.callback_data ?? '';
    telegram.failures.push(FakeTelegram.refusal(400));
    await chat.receive(telegram.press(yes, ME));
    expect(telegram.calls.at(-1)).toMatchObject({ method: 'editMessageText' });
    expect(telegram.calls.at(-1)?.text).toContain('השינוי נשמר');
  });

  it('answers a new bot, whose message numbers start again', async () => {
    model.answers.push(plan({ ask_back: 'meaning' }), plan({ ask_back: 'meaning' }));
    const update = telegram.write('hmm ok then', ME);
    await chat.receive(update);
    db.prepare("UPDATE chat_turns SET channel = 'telegram:9:42'").run();
    await chat.receive(update);
    expect(telegram.texts).toEqual([expect.stringMatching(MEANING), expect.stringMatching(MEANING)]);
  });

  it('gives up on an answer that Telegram will never take', async () => {
    model.answers.push(plan({ ask_back: 'meaning' }));
    telegram.failures.push(null, FakeTelegram.refusal(400));
    await chat.receive(telegram.write('hmm ok then', ME));
    await chat.advance();
    expect(telegram.texts).toEqual([]);
  });
});
