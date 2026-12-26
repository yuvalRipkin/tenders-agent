import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Businesses } from '../../src/chat/businesses.ts';
import { createLogger } from '../../src/log.ts';
import type { Business } from '../../src/profile.ts';
import { openDatabase } from '../../src/store/database.ts';
import { Store } from '../../src/store/store.ts';
import { FakeModel, plan } from '../helpers/model.ts';
import { NOW, tender } from '../helpers/tenders.ts';

/** What the conversation says when it did not understand. */
const ASKS = { he: 'לא הבנתי למה הכוונה. אפשר לכתוב את זה אחרת?', en: 'I did not understand what you mean. Can you write it in another way?' };

const business = (id: string, name: string): Business => ({ name, file: `${id}.json`, profile: { id, goal: `goal of ${id}`, description: 'd', exclusions: [] } });
const ALL: [Business, ...Business[]] = [business('software', 'תוכנה'), business('medical-supplies', 'ציוד רפואי'), business('training', 'הדרכה')];
const CHANNEL = 'test';

let db: Database.Database;
let store: Store;
let model: FakeModel;
beforeEach(() => {
  db = openDatabase(':memory:');
  store = new Store(db);
  model = new FakeModel();
});
afterEach(() => { db.close(); });

const open = (businesses = ALL) =>
  new Businesses(businesses, { store, connect: model.connect, now: () => NOW, log: createLogger({ write: () => undefined }) });
async function say(text: string, talk = open(), messageId?: string) {
  const turn = await talk.say({ channel: CHANNEL, text, ...(messageId === undefined ? {} : { messageId }) });
  if (turn) talk.delivered(turn.id);
  return turn?.reply?.text ?? null;
}
const chosen = () => store.chat.chosenBusiness(CHANNEL);
const newGoal = (goal: string) => plan({ new_profile: { goal, description: 'd', exclusions: [] } });
const goalOf = (index: number) => store.chat.currentProfile(ALL[index]!.profile).profile.goal;

describe('Businesses', () => {
  it.each([
    ['הדרכה', 'training'], ['עבור להדרכה', 'training'], ['תעבור בבקשה לעסק הדרכה.', 'training'], ['בוא נעבור לעסק של הדרכה', 'training'],
    ['תעברי לציוד רפואי בבקשה', 'medical-supplies'], ['medical supplies', 'medical-supplies'], ['/training', 'training'],
    ['Switch to the training business', 'training'], ['go back to Medical-Supplies!', 'medical-supplies'],
  ])('switches by "%s", without a model', async (text, id) => {
    expect(await say(text)).toMatch(/עברנו לדבר על|Now we are talking about/);
    expect(chosen()).toBe(id);
    expect(model.asked).toEqual([]);
  });

  it.each([
    'מכרזים עבור הדרכה', 'תחליף הדרכה בייעוץ', 'יש הדרכה באשדוד?', 'change training to consulting', 'training tenders', 'עבור להדרכה ותראה מכרזים',
  ])('leaves "%s" to the conversation', async (text) => {
    model.answers.push(plan({ ask_back: 'meaning' }));
    expect(await say(text)).toBe(`## תוכנה\n\n${/[א-ת]/.test(text) ? ASKS.he : ASKS.en}`);
    expect(chosen()).toBeNull();
  });

  it('works on the business that was chosen, also after a restart, and in this channel only', async () => {
    await say('הדרכה');
    model.answers.push(plan({ ask_back: 'meaning' }), plan({ ask_back: 'meaning' }));
    expect(await say('hello there')).toBe(`## הדרכה\n\n${ASKS.en}`);
    expect(model.asked[0]?.text).toContain('goal of training');
    expect(model.asked[0]?.text).not.toContain('goal of software');
    expect((await open().say({ channel: 'other', text: 'hello there' }))?.reply?.text).toBe(`## תוכנה\n\n${ASKS.en}`);
  });

  it('keeps the messages, opinions and changes of each business apart', async () => {
    store.tenders.saveList([tender('1')], true, NOW);
    model.answers.push(newGoal('new'), plan({ ask_back: 'meaning' }), plan({ opinions: [{ tender_number: '1', title_words: null, relevant: false }] }));
    await say('change the goal');
    await say('הדרכה');
    // The yes is about nothing here.
    expect(await say('yes')).toBe(`## הדרכה\n\n${ASKS.en}`);
    await say('1 is not relevant');
    expect(goalOf(0)).toBe('goal of software');
    expect([...store.feedback.personOpinions('training')]).toEqual([['1', false]]);
    expect(store.feedback.personOpinions('software').size).toBe(0);
    // The older messages of the first business are not seen by the second.
    expect(model.asked.at(-1)?.text).not.toContain('change the goal');
  });

  it('does not take a yes after a switch back for an answer to an older proposal', async () => {
    model.answers.push(newGoal('new'));
    await say('change the goal');
    await say('הדרכה');
    await say('תוכנה');
    model.answers.push(plan({ ask_back: 'meaning' }));
    expect(await say('yes')).toBe(`## תוכנה\n\n${ASKS.en}`);
    expect(goalOf(0)).toBe('goal of software');
  });

  it('saves a pressed yes for the business of the proposal, whatever is chosen now', async () => {
    model.answers.push(newGoal('new'));
    const turn = await open().say({ channel: CHANNEL, text: 'change the goal' });
    await say('הדרכה');
    const { asked } = open().answerProposal(turn!.reply!.proposalId!, true);
    expect(asked?.reply?.text).toMatch(/^## תוכנה/);
    expect([goalOf(0), goalOf(2)]).toEqual(['new', 'goal of training']);
  });

  it('shows the name once when it shows a proposal again', async () => {
    model.answers.push(newGoal('new'), plan());
    await say('change the goal');
    expect((await say('hmm'))!.match(/## תוכנה/g)).toHaveLength(1);
  });

  it('lists the businesses, and says in the help how to switch', async () => {
    await say('הדרכה');
    expect(await say('עסקים')).toBe('## הדרכה\n\nאנחנו מדברים על הדרכה. אפשר לעבור לעסק אחר ולכתוב רק את השם שלו: תוכנה, ציוד רפואי.');
    expect(await say('/help')).toContain('write only its name: תוכנה, ציוד רפואי');
    expect(chosen()).toBe('training');
  });

  it('handles a message that arrives twice once', async () => {
    await say('הדרכה', open(), '7');
    await say('תוכנה', open(), '8');
    expect(await say('הדרכה', open(), '7')).toBeNull();
    expect(chosen()).toBe('software');
  });

  it('goes back to the first one when the chosen one left the setting', async () => {
    await say('הדרכה');
    model.answers.push(plan({ ask_back: 'meaning' }));
    expect(await say('hello', open([ALL[0], ALL[1]!]))).toBe(`## תוכנה\n\n${ASKS.en}`);
  });

  it('shows nothing of this when there is one business', async () => {
    const one = open([ALL[0]]);
    model.answers.push(plan({ ask_back: 'meaning' }), plan({ ask_back: 'meaning' }));
    expect([await say('עסקים', one), await say('software', one)]).toEqual([ASKS.he, ASKS.en]);
    expect(await say('help', one)).not.toContain('עסק אחר');
    one.choose(CHANNEL, 'software');
    expect(chosen()).toBeNull();
  });

  it('tells about the last run of the business that is talked about', async () => {
    store.tenders.saveList([tender('1')], true, NOW);
    store.tenders.finishSync(store.tenders.startSync(NOW), { status: 'completed', error: null, metrics: null }, NOW);
    store.runs.startRun('r1', 'software', NOW);
    store.runs.startRun('r2', 'training', new Date(NOW.getTime() + 1));
    store.runs.failRun('r2', 'stopped', null, NOW);
    model.answers.push(plan({ question: 'did the last search work?', look_in: 'open_tenders' }), { text: 'Yes.', tender_numbers: [] });
    await say('Did the last search work?');
    expect(model.asked[1]?.input['facts']).toMatchObject({ last_run: { status: 'running' } });
  });
});
