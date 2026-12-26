// The product rule in PRODUCT.md: what the app can do, the agent can do in the conversation. These tables fail
// the type check when something new is added without saying which ability covers it. The pages of the web app
// have the same tables in web/tests/abilities.test.ts.
import { readFileSync } from 'node:fs';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ABILITIES, ABILITY_LIST, type Ability } from '../../src/chat/abilities.ts';
import { Conversation } from '../../src/chat/conversation.ts';
import type { Reading } from '../../src/chat/readings.ts';
import { TEXTS } from '../../src/chat/text.ts';
import { createLogger } from '../../src/log.ts';
import { openDatabase } from '../../src/store/database.ts';
import { Store } from '../../src/store/store.ts';
import type { TriageRequestKind } from '../../src/store/triage.ts';
import { edits, FakeModel, plan } from '../helpers/model.ts';
import { NOW, tender } from '../helpers/tenders.ts';

/** What the agent cannot do yet, and why. Take a line out once it can. */
interface NotYet { notYet: string }

const TOOLS: Record<TriageRequestKind, Ability[] | NotYet> = {
  card: ['triage', 'conditions', 'scoring', 'risks'],
  dates_and_papers: ['dates', 'papers'],
  question: { notYet: 'a free question about the documents needs the triage service, which the conversation does not start' },
};
const FOUND: Record<Exclude<keyof Reading, 'verdict' | 'isOutdated'>, Ability> = {
  notMet: 'conditions', unknown: 'conditions', met: 'conditions', dates: 'dates', papers: 'papers', scoring: 'scoring', risks: 'risks', gaps: 'conditions',
};
/** The tools for other agents, in src/mcp/server.ts. */
const FOR_OTHER_AGENTS: Record<string, Ability[]> = { search_tenders: ['search'], get_tender: ['search', 'fit'], list_matches: ['fit'], send_feedback: ['feedback'] };

const [A, B] = ['4000000011', '4000000012'];
const about = (topic: string, ...numbers: string[]) => plan({ question: 'q', look_in: 'these_tenders', tender_numbers: numbers, topic });
const ADVICE = { text: 'The words of the adviser.' };
const LIST = { total: 1, items: [{ text: 'Something found', quote: 'q', place: 'Booklet, page 2' }] };
/** For each ability: what the models answer, and what only this ability shows. */
const USES: Record<Ability, { answers: object[]; shows: string }> = {
  search: { answers: [plan({ question: 'q', look_in: 'open_tenders' }), { text: 'One.', tender_numbers: [A] }], shows: 'Found one tender:' },
  fit: { answers: [about('general', A), ADVICE], shows: ADVICE.text },
  conditions: { answers: [about('conditions', A), ADVICE], shows: '### Not met (1)' },
  compare: { answers: [about('compare', A, B), ADVICE], shows: '| --- |' },
  dates: { answers: [about('dates', A), ADVICE], shows: '### Dates in the documents (1)' },
  papers: { answers: [about('papers', A), ADVICE], shows: '### To submit with the offer (1)' },
  scoring: { answers: [about('scoring', A), ADVICE], shows: '### How offers are scored (1)' },
  risks: { answers: [about('risks', A), ADVICE], shows: '### Risks (1)' },
  triage: { answers: [plan({ run_triage: true, tender_numbers: [B] })], shows: 'The triage starts.' },
  company: { answers: [plan({ company_edits: edits({ founded_year: 2015 }) })], shows: '2015' },
  profile: { answers: [plan({ new_profile: { goal: 'only cyber', description: 'd', exclusions: [] } })], shows: 'only cyber' },
  feedback: { answers: [plan({ opinions: [{ tender_number: A, title_words: null, relevant: false }] })], shows: 'not relevant' },
  history: { answers: [plan({ show: 'changes' })], shows: 'No change was saved yet' },
  runs: { answers: [plan({ show: 'status' })], shows: 'I last checked tenders' },
  reminders: { answers: [plan({ reminder: true, tender_numbers: [B] })], shows: TEXTS.en.reminders },
};

let db: Database.Database;
let store: Store;
beforeEach(() => {
  db = openDatabase(':memory:');
  store = new Store(db);
  store.tenders.saveList([tender(A), tender(B)], true, NOW);
  store.tenders.finishSync(store.tenders.startSync(NOW), { status: 'completed', error: null, metrics: null }, NOW);
  store.runs.startRun('r', 'p', NOW);
});
afterEach(() => { db.close(); });

describe('everything here is available to the agent', () => {
  it.each(Object.entries(USES))('%s', async (_, { answers, shows }) => {
    const model = new FakeModel();
    model.answers.push(...answers);
    const reading: Reading = { verdict: 'v', notMet: LIST, unknown: LIST, met: LIST, dates: LIST, papers: LIST, scoring: LIST, risks: LIST, gaps: [], isOutdated: false };
    const conversation = new Conversation({
      store, connect: model.connect, profile: { id: 'p', goal: 'g', description: 'd', exclusions: [] }, now: () => NOW, log: createLogger({ write() {} }),
      triages: { find: (number) => (number === A ? reading : null), done: () => [A], start: () => 'The triage starts.' },
    });
    const turn = await conversation.say({ channel: 'test', text: `Please do this for ${A} and ${B}` });
    expect(turn?.reply?.text).toContain(shows);
  });

  it('covers each tool of the triage and each tool for other agents', () => {
    const named = [...Object.values(TOOLS).flatMap((one) => ('notYet' in one ? [] : one)), ...Object.values(FOUND), ...Object.values(FOR_OTHER_AGENTS).flat()];
    expect(named.filter((one) => !(one in ABILITIES))).toEqual([]);
    const tools = [...readFileSync('src/mcp/server.ts', 'utf8').matchAll(/registerTool\(\s*'(\w+)'/g)].map(([, name]) => name);
    expect(tools.sort()).toEqual(Object.keys(FOR_OTHER_AGENTS).sort());
  });

  it('is told to every model that writes to the person', () => {
    for (const words of Object.values(ABILITIES)) expect(ABILITY_LIST).toContain(words);
    expect(readFileSync('src/chat/questions.ts', 'utf8').match(/\$\{ABILITY_LIST\}/g)).toHaveLength(2);
  });
});
