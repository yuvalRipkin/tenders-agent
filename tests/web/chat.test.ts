import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createLogger } from '../../src/log.ts';
import { loadProfile } from '../../src/profile.ts';
import { ChatStore } from '../../src/store/chat.ts';
import { openDatabase } from '../../src/store/database.ts';
import { demoDatabase } from '../../src/web/demo-store.ts';
import { readApp, site } from '../../src/web/site.ts';
import { factsOf, networkOf, Visitors, WEB_LIMITS, type VisitorLimits } from '../../src/web/visitors.ts';
import { emptyCompany, loadCompany } from '../../src/company.ts';
import { FakeModel, plan } from '../helpers/model.ts';

const profile = loadProfile('profiles/software.json');
const demo = demoDatabase(JSON.parse(readFileSync('web/src/data/saved/tenders.json', 'utf8')), profile);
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
  visitors = new Visitors({ demo, spending, connect: model.connect, profile, now: () => clock, log, limits: { ...WEB_LIMITS, ...limits } });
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

/** Fails when the message was refused. */
async function say(message: string, id: string | null = null, address = '1.1.1.1', company = facts) {
  const said = await visitors.say(id, address, message, company);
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
    model.answers.push(...answers(...CYBER), plan({ ask_back: 'מה לבדוק?' }));
    const { visitor } = await say('סייבר');
    expect((await say('והשני?', visitor)).visitor).toBe(visitor);
    expect(model.asked[2]?.input['earlier']).toEqual([{ wrote: 'סייבר', shown: CYBER }]);
  });

  it('changes the profile only for themselves', async () => {
    open();
    model.answers.push(newGoal('רק מכרזי סייבר'));
    const { visitor } = await say('לחפש רק סייבר');
    expect((await say('כן', visitor)).text).toContain('השינוי נשמר.');
    model.answers.push(plan({ ask_back: '?' }), plan({ ask_back: '?' }));
    await say('מה בפרופיל?', visitor);
    await say('מה בפרופיל?');
    expect(model.asked.slice(1).map(({ input }) => (input['profile'] as { goal: string }).goal)).toEqual(['רק מכרזי סייבר', profile.goal]);
  });

  it('gets the facts of the form into the conversation, and those of the conversation into the form', async () => {
    open();
    model.answers.push(plan({ company_edits: { founded_year: 2015, turnover: [], staff: [], certificates: [], projects: [], other: [] } }), plan({ show: 'details' }));
    const asked = await say('We were founded in 2015');
    expect(asked).toMatchObject({ asksYes: true });
    expect(asked).not.toHaveProperty('company');
    const changed = await say('yes', asked.visitor);
    expect(changed).toMatchObject({ asksYes: false, company: { ...facts, foundedYear: 2015 } });
    expect((await say('What do you know about us?', asked.visitor, '1.1.1.1', { ...factsOf(emptyCompany('x')), certificates: ['ISO 27001'] })).text).toMatch(/Certificate: ISO 27001$/m);
  });

  it('is forgotten after half an hour, and starts again', async () => {
    open();
    model.answers.push(plan({ ask_back: '?' }), plan({ ask_back: '?' }));
    const { visitor } = await say('שלום לך', null);
    clock = new Date(clock.getTime() + WEB_LIMITS.idleMs + 1);
    const again = await say('עוד משהו', visitor);
    expect(again.visitor).not.toBe(visitor);
    expect(model.asked[1]?.input['earlier']).toEqual([]);
  });

  it('leaves no words in the record of the spending or in the log', async () => {
    open();
    model.answers.push(plan({ ask_back: '?' }));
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
    model.answers.push(plan({ ask_back: '?' }), plan({ ask_back: '?' }));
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
    model.answers.push(plan({ ask_back: '?' }), plan({ ask_back: '?' }), plan({ ask_back: '?' }));
    await say('a');
    expect(await visitors.say(null, '1.1.1.1', 'b', facts)).toEqual({ refused: 'too_many_messages' });
    await say('c', null, '2.2.2.2');
    clock = new Date('2026-12-27T20:00:00Z');
    await say('d');
  });

  it('answer one message of a visitor at a time, and only some at once', async () => {
    open({ atOnce: 1 });
    model.answers.push(plan({ ask_back: '?' }));
    const first = visitors.say(null, '1.1.1.1', 'a', facts);
    expect(await visitors.say(null, '2.2.2.2', 'b', facts)).toEqual({ refused: 'busy' });
    expect(await first).toHaveProperty('visitor');
  });

  it('keep only some conversations in memory', async () => {
    open({ visitors: 1 });
    model.answers.push(plan({ ask_back: '?' }), plan({ ask_back: '?' }), plan({ ask_back: '?' }));
    const { visitor } = await say('a');
    await say('b');
    expect((await say('c', visitor)).visitor).not.toBe(visitor);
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
  const app = readApp(folder);
  const post = (body: unknown, headers: Record<string, string> = {}) => site(app, open(), log)(
    new Request('http://web/api/chat', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', ...headers } }), '1.1.1.1',
  );
  const get = (address: string) => site(app, open(), log)(new Request(`http://web${address}`), '1.1.1.1');

  it('gives the app, which then knows that it can chat', async () => {
    const page = await get('/');
    expect(await page.text()).toContain('<html data-chat lang="en">');
    expect(page.headers.get('content-security-policy')).toBe("frame-ancestors 'none'");
    expect((await get('/assets/a.js')).headers.get('content-type')).toContain('javascript');
    for (const address of ['/package.json', '/assets/../../package.json', '/assets/%2e%2e/index.html', '/assets']) expect((await get(address)).status).toBe(404);
  });

  it('answers a message', async () => {
    model.answers.push(plan({ ask_back: 'What do you mean?' }));
    const response = await post({ company: facts, visitor: null, message: 'hello there' });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ text: 'What do you mean?', shown: [] });
  });

  it.each([
    ['from another site', { company: facts, visitor: null, message: 'a' }, { 'sec-fetch-site': 'cross-site' }, 403],
    ['of a plain form', { company: facts, visitor: null, message: 'a' }, { 'content-type': 'text/plain' }, 403],
    ['that is not JSON', '{', {}, 400],
    ['without words', { company: facts, visitor: null, message: ' ' }, {}, 400],
    ['that is too long', { company: facts, visitor: null, message: 'a'.repeat(13_000) }, {}, 400],
    ['with facts that are none', { visitor: null, message: 'a', company: { ...facts, foundedYear: 'x' } }, {}, 400],
    ['with a made-up visitor', { company: facts, visitor: 'x', message: 'a' }, {}, 400],
  ])('refuses a message %s', async (_, body, headers, status) => {
    expect((await post(body, headers)).status).toBe(status);
    expect(model.asked).toEqual([]);
  });
});
