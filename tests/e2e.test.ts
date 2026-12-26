// The whole agent over the saved pages of the site: sync, filter, both looks, report and
// memory. Only the site and the model provider are fake. Each step opens the files again, as the
// separate commands of a day do.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SqliteSaver } from '@langchain/langgraph-checkpoint-sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { renderResult } from '../src/graph/report.ts';
import { TendersAgent } from '../src/graph/run.ts';
import { runMetrics } from '../src/graph/state.ts';
import { createLogger } from '../src/log.ts';
import { createAgentModels } from '../src/models/agent-models.ts';
import type { AskModel } from '../src/models/ask.ts';
import { loadProfile } from '../src/profile.ts';
import { MrGovIlSource } from '../src/source/mr-gov-il/source.ts';
import { PoliteFetcher } from '../src/source/polite-fetcher.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { syncTenders } from '../src/daily/sync.ts';

const PAGES = 'tests/fixtures/mr-gov-il';
/** The saved list says it has 9,096 results. The test site has only the 20 of this page. */
const LIST = readFileSync(`${PAGES}/search-page-1.html`, 'utf8').replace('9,096', '20');
const DETAIL = readFileSync(`${PAGES}/detail-4000620575.html`, 'utf8');

const CYBER = '4000627050';
const INTERNET = '4000624931';
/** "מחשבים ניידים" is an exclusion of the software profile. */
const LAPTOPS = '4000626738';
const ARTS = '4000627052';
const NEW = '4000627099';

const profile = loadProfile('profiles/software.json');
const log = createLogger({ write: () => undefined });

let dir: string;
let clock: number;
let list: string;
/** Publication numbers that each question to a model was about. */
let judged: string[];
let lookedInto: string[];
let requests: number;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'e2e-'));
  list = LIST;
  judged = [];
  lookedInto = [];
  requests = 0;
});
afterEach(() => rmSync(dir, { recursive: true }));

const verdictOn = (title: string) => (title.includes('סייבר') ? 'match' : title.includes('אינטרנט') ? 'unclear' : 'reject');

/** Stands in for the provider, below the prompts and the checks of the answers. */
const ask: AskModel = (question) => {
  const input = JSON.parse(question.input) as {
    tenders?: { publicationNumber: string; title: string }[];
    tender?: { publicationNumber: string; title: string };
  };
  const answer = ({ publicationNumber, title }: { publicationNumber: string; title: string }) => {
    const verdict = verdictOn(title);
    return { publicationNumber, reason: 'בדיקה', verdict, score: verdict === 'reject' ? 0 : 80, confidence: 0.9 };
  };
  let value: unknown;
  if (input.tenders) {
    judged.push(...input.tenders.map((t) => t.publicationNumber));
    value = { judgments: input.tenders.map(answer) };
  } else if (input.tender) {
    lookedInto.push(input.tender.publicationNumber);
    value = answer(input.tender);
  }
  return Promise.resolve({ value: question.schema.parse(value), costUsd: 0.0001 });
};

async function withStore<T>(work: (store: Store) => Promise<T>): Promise<T> {
  const db = openDatabase(path.join(dir, 'agent.sqlite'));
  try {
    return await work(new Store(db));
  } finally {
    db.close();
  }
}

function sync(at: string) {
  clock = Date.parse(at);
  return withStore((store) => {
    const fetcher = new PoliteFetcher({
      cacheDir: path.join(dir, 'cache'),
      now: () => clock,
      sleep: (ms) => {
        clock += ms;
        return Promise.resolve();
      },
      fetch: (input) => {
        requests += 1;
        const number = /\/p\/(\d+)$/.exec(new URL(input as string).pathname)?.[1];
        return Promise.resolve(new Response(number ? DETAIL.replaceAll('4000620575', number) : list));
      },
    });
    return syncTenders({ source: new MrGovIlSource(fetcher), store, now: () => new Date(clock), log });
  });
}

/** Runs the agent and returns what a person reads. */
function run() {
  judged = [];
  lookedInto = [];
  return withStore(async (store) => {
    const checkpointer = SqliteSaver.fromConnString(path.join(dir, 'checkpoints.sqlite'));
    try {
      const agent = new TendersAgent({ store, checkpointer, log, now: () => new Date(clock), models: createAgentModels(ask) });
      const state = await agent.start(profile);
      const text = renderResult(state, runMetrics(state), store.tenders.lastSync());
      const links = [...text.matchAll(/https:\/\/mr\.gov\.il\/ilgstorefront\/he\/p\/(\d+)/g)].map((m) => m[1]);
      return { text, links, state };
    } finally {
      checkpointer.db.close();
    }
  });
}

describe('from the saved pages to the report', () => {
  it('reports what fits in the first run, nothing in the second, and only a new tender on the next day', async () => {
    expect((await sync('2026-12-26T05:00:00Z')).metrics).toMatchObject({ listed: 20, added: 20, complete: true, pagesFailed: 0 });
    const afterSync = requests;

    const first = await run();
    expect(first.links).toEqual([CYBER, INTERNET]);
    expect(first.text.indexOf('מכרזים מתאימים (1)')).toBeLessThan(first.text.indexOf('כדאי לבדוק (1)'));
    expect(first.state.problems).toEqual([]);
    expect(judged).toEqual(expect.arrayContaining([CYBER, INTERNET, ARTS]));
    expect(judged).not.toContain(LAPTOPS);
    expect(new Set(judged).size).toBe(judged.length);
    // The unclear one first, and then the match, because a title alone does not settle a match either.
    expect(lookedInto).toEqual([INTERNET, CYBER]);

    const second = await run();
    expect(second.links).toEqual([]);
    expect(second.text).toContain('לא נמצאו מכרזים חדשים');
    expect([judged, lookedInto]).toEqual([[], []]);
    // The agent works only from the saved copy.
    expect(requests).toBe(afterSync);

    // The next morning a new cyber tender is on the list, in the place of an old one.
    list = LIST.replaceAll(ARTS, NEW).replace(/למתן שירותי הדרכה והנחייה בתחומי האמנויות\s+השונים/, 'שירותי סייבר למשרד ממשלתי');
    expect(list).toContain('שירותי סייבר למשרד ממשלתי');
    expect((await sync('2026-12-27T05:00:00Z')).metrics).toMatchObject({ added: 1, delisted: 1, changed: 0, pagesRead: 1 });
    const third = await run();
    expect(third.links).toEqual([NEW]);
    expect(judged).toEqual([NEW]);
    expect((await run()).links).toEqual([]);
  });

  it('reports nothing whose deadline passed between the sync and the run', async () => {
    await sync('2026-12-26T05:00:00Z');
    clock = Date.parse('2027-01-18T10:00:00Z');
    expect((await run()).links).toEqual([]);
    expect(judged).not.toContain(CYBER);
  });
});
