import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TEXTS } from '../../src/chat/text.ts';
import { createLogger } from '../../src/log.ts';
import { loadProfile } from '../../src/profile.ts';
import { ChatStore } from '../../src/store/chat.ts';
import { openDatabase } from '../../src/store/database.ts';
import { factsOf } from '../../src/web/facts.ts';
import { savedForDemo } from '../../src/web/saved-files.ts';
import { readApp, site } from '../../src/web/site.ts';
import { networkOf, Visitors, WEB_LIMITS, type Message, type VisitorLimits } from '../../src/web/visitors.ts';
import { toFacts } from '../../web/src/data/chat.ts';
import type { Company } from '../../web/src/data/types.ts';
import { TO_REPLAY } from '../../web/src/data/saved-questions.ts';
import { emptyCompany, loadCompany } from '../../src/company.ts';
import { FakeModel, plan } from '../helpers/model.ts';

const profile = loadProfile('profiles/software.json');
const saved = savedForDemo('web/src/data/saved', loadCompany('companies/example.json'), profile);
const facts = factsOf(loadCompany('companies/example.json'));
const CYBER = ['4000624393', '4000627050', '4000624935'];

let db: Database.Database;
let spending: ChatStore;
let model: FakeModel;
let clock: Date;
let logged: string;
let visitors: Visitors;
const log = createLogger({ write: (line: string) => { logged += line; } });
const open = (limits: Partial<VisitorLimits> = {}) => {
  visitors = new Visitors({ ...saved, spending, connect: model.connect, profile, now: () => clock, log, limits: { ...WEB_LIMITS, ...limits } });
  return visitors;
};
beforeEach(() => {
  db = openDatabase(':memory:');
  spending = new ChatStore(db);
  model = new FakeModel();
  clock = new Date('2026-12-26T20:00:00Z');
  logged = '';
});
afterEach(() => {
  visitors.close();
  db.close();
});

const messageOf = (text: string, visitor: string | null = null, changes: Partial<Message> = {}): Message => ({ visitor, text, company: facts, companyChanged: false, openTender: null, replies: null, ...changes });
/** Fails when the message was refused. */
async function say(message: string, id: string | null = null, address = '1.1.1.1', changes: Partial<Message> = {}) {
  const said = await visitors.say(messageOf(message, id, changes), address);
  if ('refused' in said) throw new Error(said.refused);
  return said;
}
const answers = (...numbers: string[]) => [plan({ question: 'cyber', look_in: 'open_tenders' }), { text: 'אלה המכרזים.', tender_numbers: numbers }];
const newGoal = (goal: string) => plan({ new_profile: { goal, description: profile.description, exclusions: profile.exclusions } });

describe('a visitor', () => {
  it('gets an answer from the tenders that the app shows', async () => {
    open();
    model.answers.push(...answers(...CYBER));
    const { text, shown } = await say('אילו מכרזי סייבר פתוחים?');
    expect(shown).toEqual(CYBER);
    expect(text).toContain('https://mr.gov.il/ilgstorefront/he/p/4000624935');
    expect(model.asked[1]?.text).toContain('match 98');
  });

  it('can go on, and "the second one" means the last list', async () => {
    open();
    model.answers.push(...answers(...CYBER), plan({ ask_back: 'meaning' }));
    const { visitor } = await say('סייבר');
    expect((await say('והשני?', visitor)).visitor).toBe(visitor);
    expect(model.asked[2]?.input['earlier']).toEqual([{ wrote: 'סייבר', shown: CYBER }]);
  });

  it('changes the profile only for themselves', async () => {
    open();
    model.answers.push(newGoal('רק מכרזי סייבר'));
    const { visitor } = await say('לחפש רק סייבר');
    expect((await say('כן', visitor)).text).toContain('השינוי נשמר.');
    model.answers.push(plan({ ask_back: 'meaning' }), plan({ ask_back: 'meaning' }));
    await say('מה בפרופיל?', visitor);
    await say('מה בפרופיל?');
    expect(model.asked.slice(1).map(({ input }) => (input['profile'] as { goal: string }).goal)).toEqual(['רק מכרזי סייבר', profile.goal]);
  });

  it('gets the facts of the form into the conversation, and those of the conversation into the form', async () => {
    open();
    model.answers.push(plan({ company_edits: { founded_year: 2015, turnover: [], staff: [], certificates: [], projects: [], other: [] } }), plan({ show: 'details' }));
    const asked = await say('We were founded in 2015');
    expect(asked).toMatchObject({ asksYes: true });
    expect(asked.company).toEqual(facts);
    const changed = await say('yes', asked.visitor);
    expect(changed).toMatchObject({ asksYes: false, company: { ...facts, foundedYear: 2015 } });
    expect((await say('What do you know about us?', asked.visitor, '1.1.1.1', { companyChanged: true, company: { ...factsOf(emptyCompany('x')), certificates: ['ISO 27001'] } })).text).toMatch(/Certificate: ISO 27001$/m);
  });

  it('is asked for a missing part, and not for a yes to nothing', async () => {
    open();
    model.answers.push(plan({ company_edits: { founded_year: null, turnover: [{ year: null, nis: 5_000 }], staff: [], certificates: [], projects: [], other: [] } }));
    const { text, asksYes } = await say('Our turnover was 5,000');
    expect(text).toContain('In which year');
    expect(asksYes).toBe(false);
  });

  it('keeps an accepted change when its answer did not reach the page', async () => {
    open();
    model.answers.push(plan({ company_edits: { founded_year: 2015, turnover: [], staff: [], certificates: [], projects: [], other: [] } }), plan({ ask_back: 'meaning' }));
    const { visitor } = await say('We were founded in 2015');
    await say('yes', visitor);
    expect((await say('yes', visitor)).company.foundedYear).toBe(2015);
  });

  it('has made no change when the conversation starts', async () => {
    open();
    model.answers.push(plan({ show: 'changes' }));
    expect((await say('Which changes did I make?')).text).toContain('No change was saved yet');
  });

  it('has their facts cleaned like their words, and cannot change them unless the form was saved', async () => {
    open();
    model.answers.push(plan({ ask_back: 'meaning' }), plan({ ask_back: 'meaning' }));
    const { visitor, company } = await say('hello there', null, '1.1.1.1', { company: { ...facts, other: ['a\u200bb https://bad.example/x', 'c'.repeat(900)] } });
    expect(company.other).toEqual(['ab', `${'c'.repeat(299)}…`]);
    expect((await say('hello again', visitor, '1.1.1.1', { company: { ...facts, other: ['something else'] } })).company.other).toEqual(company.other);
  });

  it('starts a triage in the conversation, whose answers the agent then knows', async () => {
    open();
    const start = plan({ run_triage: true, tender_numbers: [TO_REPLAY] });
    const ask = plan({ question: 'Can we bid?', look_in: 'these_tenders', tender_numbers: [TO_REPLAY], topic: 'conditions' });
    model.answers.push(ask, { text: 'Nobody knows yet.' }, start, ask, { text: 'Not now.' }, start, { text: 'Not now.' });
    const before = await say('Can we bid on it?', null, '1.1.1.1', { openTender: TO_REPLAY });
    expect(model.asked[0]?.input['open_tender']).toBe(TO_REPLAY);
    expect(model.asked[1]?.text).toContain('"documents":"not read"');
    const started = await say('Run a triage on it', before.visitor);
    expect(started).toMatchObject({ starts: TO_REPLAY, shown: [TO_REPLAY] });
    const after = await say('Can we bid on it?', before.visitor, '1.1.1.1', { replies: { commitment: 'no' } });
    expect(after.starts).toBeNull();
    expect(after.text).toMatch(/### Not met \(1\)\n- .*16 million/);
    // It is done, so it does not start again.
    expect((await say('Run a triage on it', before.visitor, '1.1.1.1', { replies: { commitment: 'no' } })).starts).toBeNull();
  });

  it('hears that a triage is older than the facts of the company, and only then', async () => {
    open();
    const example = JSON.parse(readFileSync('web/src/data/saved/company.json', 'utf8')) as Company;
    const isOld = async (company: Company, language: 'he' | 'en') => {
      model.answers.push(plan({ question: 'q', look_in: 'these_tenders', tender_numbers: [CYBER[1]], topic: 'conditions' }), { text: 'Yes.' });
      return (await say(`Can we bid on ${CYBER[1]}?`, null, '1.1.1.1', { company: toFacts(company, language) })).text.includes('before the facts of the company changed');
    };
    expect([await isOld(example, 'he'), await isOld(example, 'en')]).toEqual([false, false]);
    expect(await isOld({ ...example, approvals: { ...example.approvals, clearance: 'yes' } }, 'en')).toBe(true);
  });

  it('starts no triage that the demo does not have, and can ask by the English title', async () => {
    open();
    model.answers.push(plan({ run_triage: true, tender_numbers: ['4000625236'] }), plan({ ask_back: 'meaning' }));
    const { starts, text } = await say('Run a triage on 4000625236');
    expect(starts).toBeNull();
    expect(text).toContain('The demo has no saved triage');
    const [english] = saved.titles.get(CYBER[1]!)!;
    await say(`What about "${english}"?`);
    expect(model.asked.at(-1)?.input['message']).toContain(CYBER[1]);
  });

  it('sees when the tenders were read only below tenders', async () => {
    open();
    model.answers.push(...answers(), ...answers(...CYBER));
    expect((await say('Is there anything about space?')).text).not.toContain('The tenders were read');
    expect((await say('Is there anything about cyber?')).text).toContain('The tenders were read');
  });

  it('is told about impossible facts, before anything is paid', async () => {
    open();
    for (const company of [{ ...facts, foundedYear: 218 }, { ...facts, other: Array.from({ length: 40 }, (_, index) => `${index} ${'a'.repeat(290)}`) }]) {
      expect(await visitors.say(messageOf('hello', null, { company }), '1.1.1.1')).toEqual({ refused: 'company' });
    }
  });

  it('is forgotten after half an hour, and hears it', async () => {
    open();
    model.answers.push(plan({ ask_back: 'meaning' }), plan({ ask_back: 'meaning' }));
    const { visitor } = await say('hello there');
    clock = new Date(clock.getTime() + WEB_LIMITS.idleMs + 1);
    expect(await visitors.say(messageOf('yes', visitor), '1.1.1.1')).toEqual({ refused: 'ended' });
    await say('something else');
    expect(model.asked[1]?.input['earlier']).toEqual([]);
  });

  it('leaves no words in the record of the spending or in the log', async () => {
    open();
    model.answers.push(plan({ ask_back: 'meaning' }));
    await say('סוד גדול');
    expect(db.serialize().includes(Buffer.from('סוד'))).toBe(false);
    expect(logged).not.toContain('סוד');
    expect(spending.spentOn('2026-12-26')).toBeGreaterThan(0);
  });
});

describe('the limits', () => {
  it('stop the spending of all visitors together, also after a restart', async () => {
    const limits = { spend: { perQuestionUsd: 0.02, perDayUsd: 0.006 } };
    open(limits);
    model.outputTokens = 4_000;
    model.answers.push(plan({ ask_back: 'meaning' }), plan({ ask_back: 'meaning' }));
    await say('a', null, '1.1.1.1');
    await say('b', null, '2.2.2.2');
    expect((await say('c', null, '3.3.3.3')).text).toContain('daily spending limit');
    open(limits);
    expect((await say('d', null, '4.4.4.4')).text).toContain('daily spending limit');
    expect(model.asked).toHaveLength(2);
    expect(spending.spentOn('2026-12-26')).toBeLessThanOrEqual(0.006);
  });

  it('count a request whose answer was lost', async () => {
    open();
    model.answers.push(new Error('lost'));
    expect((await say('hello there')).text).toContain('could not answer');
    expect(spending.spentOn('2026-12-26')).toBeGreaterThan(0.002);
  });

  it('stop one address after its messages of the day, and not others', async () => {
    open({ messagesPerDay: 1 });
    model.answers.push(plan({ ask_back: 'meaning' }), plan({ ask_back: 'meaning' }), plan({ ask_back: 'meaning' }));
    await say('a');
    expect(await visitors.say(messageOf('b'), '1.1.1.1')).toEqual({ refused: 'too_many_messages' });
    await say('c', null, '2.2.2.2');
    clock = new Date('2026-12-27T20:00:00Z');
    await say('d');
  });

  it('answer one message of a visitor at a time, and only some at once', async () => {
    open({ atOnce: 1 });
    model.answers.push(plan({ ask_back: 'meaning' }));
    const first = visitors.say(messageOf('a'), '1.1.1.1');
    expect(await visitors.say(messageOf('b'), '2.2.2.2')).toEqual({ refused: 'busy' });
    expect(await first).toHaveProperty('visitor');
  });

  it('keep only some conversations in memory', async () => {
    open({ visitors: 1 });
    model.answers.push(plan({ ask_back: 'meaning' }), plan({ ask_back: 'meaning' }), plan({ ask_back: 'meaning' }));
    const { visitor } = await say('a');
    await say('b');
    expect(await visitors.say(messageOf('c', visitor), '1.1.1.1')).toEqual({ refused: 'ended' });
  });

  it('see one home behind the many addresses of IPv6', () => {
    expect(networkOf('2a02:0ed0:1:2:aaaa::1')).toBe(networkOf('2A02:ed0:1:2:bbbb:1:2:3'));
    expect(networkOf('2a02:ed0:1:3::1')).not.toBe(networkOf('2a02:ed0:1:2::1'));
    expect(networkOf('2a02::1')).toBe('2a02:0:0:0');
    expect(networkOf('::ffff:10.0.0.1')).toBe('10.0.0.1');
  });
});

describe('the site', () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'web-'));
  mkdirSync(path.join(folder, 'assets'));
  writeFileSync(path.join(folder, 'index.html'), '<!doctype html><html lang="en"></html>');
  writeFileSync(path.join(folder, 'assets/a.js'), 'let a');
  const app = readApp(folder, 'OpenAI');
  const post = (body: unknown, headers: Record<string, string> = {}) => site(app, open(), log)(
    new Request('http://web/api/chat', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', ...headers } }), '1.1.1.1',
  );
  const get = (address: string) => site(app, open(), log)(new Request(`http://web${address}`), '1.1.1.1');

  it('gives the app, which then knows that it can chat', async () => {
    const page = await get('/');
    expect(await page.text()).toContain('<html data-chat="OpenAI" lang="en">');
    expect(page.headers.get('content-security-policy')).toBe("frame-ancestors 'none'");
    expect((await get('/assets/a.js')).headers.get('content-type')).toContain('javascript');
    for (const address of ['/package.json', '/assets/../../package.json', '/assets/%2e%2e/index.html', '/assets']) expect((await get(address)).status).toBe(404);
  });

  it('answers a message', async () => {
    model.answers.push(plan({ ask_back: 'meaning' }));
    const response = await post({ ...messageOf('x'), text: 'hello there' });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ text: TEXTS.en.askBack.meaning, shown: [], starts: null });
  });

  it.each([
    ['from another site', { ...messageOf('x'), text: 'a' }, { 'sec-fetch-site': 'cross-site' }, 403],
    ['of a plain form', { ...messageOf('x'), text: 'a' }, { 'content-type': 'text/plain' }, 403],
    ['that is not JSON', '{', {}, 400],
    ['without words', { ...messageOf('x'), text: ' ' }, {}, 400],
    ['that is too long', { ...messageOf('x'), text: 'a'.repeat(2_001) }, {}, 400],
    ['with facts that are none', { ...messageOf('a'), company: { ...facts, foundedYear: 'x' } }, {}, 400],
    ['with a made-up visitor', { ...messageOf('a'), visitor: 'x' }, {}, 400],
  ])('refuses a message %s', async (_, body, headers, status) => {
    expect((await post(body, headers)).status).toBe(status);
    expect(model.asked).toEqual([]);
  });
});
