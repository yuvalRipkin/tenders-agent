import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Command, END, interrupt, START, StateGraph, StateSchema } from '@langchain/langgraph';
import { SqliteSaver } from '@langchain/langgraph-checkpoint-sqlite';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { DEFAULT_LIMITS } from '../../src/graph/graph.ts';
import { renderResult } from '../../src/graph/report.ts';
import { TendersAgent, type AgentOptions } from '../../src/graph/run.ts';
import { HESITANT_SCORE, runMetrics } from '../../src/graph/state.ts';
import { createLogger } from '../../src/log.ts';
import { createAgentModels, type AgentModels } from '../../src/models/agent-models.ts';
import { loadProfile, type Profile } from '../../src/profile.ts';
import { parseSearchPage } from '../../src/source/mr-gov-il/parse.ts';
import { openDatabase } from '../../src/store/database.ts';
import { Store } from '../../src/store/store.ts';
import type { SyncMetrics } from '../../src/store/tenders.ts';
import { type Judgment, JudgmentSchema } from '../../src/tender/judgment.ts';
import type { Tender, TenderDetails } from '../../src/tender/tender.ts';
import { details, NOW, tender } from '../helpers/tenders.ts';

const profile: Profile = { id: 'p1', goal: 'מכרזי תוכנה', description: 'חברת תוכנה', exclusions: ['אספקת'] };
const judge = (publicationNumber: string, verdict: Judgment['verdict'] = 'match'): Judgment => ({
  publicationNumber, verdict, score: verdict === 'reject' ? 0 : 70, confidence: 0.8, reason: 'סיבה',
});

let dir: string;
let open: Database.Database[];
let lines: Record<string, unknown>[];
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'run-'));
  open = [];
  lines = [];
});
afterEach(() => {
  open.forEach((db) => db.close());
  rmSync(dir, { recursive: true });
});

function openStore(): Store {
  const db = openDatabase(path.join(dir, 'agent.sqlite'));
  open.push(db);
  return new Store(db);
}

function openCheckpoints(): SqliteSaver {
  const saver = SqliteSaver.fromConnString(path.join(dir, 'checkpoints.sqlite'));
  open.push(saver.db);
  return saver;
}

const SYNC = { startedAt: NOW.toISOString(), error: null, metrics: { complete: true } as SyncMetrics };

/**
 * An agent over the same two files each time, as a new process would open them. `listed` is what
 * the site lists now. `pages` changes the saved pages, or leaves one out.
 */
function setUp(
  listed: readonly Tender[],
  options: { models?: Partial<AgentModels>; pages?: Record<string, Partial<TenderDetails> | null>; limits?: AgentOptions['limits']; now?: Date } = {},
) {
  const calls: string[] = [];
  const paid = <T>(name: string, value: T, costUsd = 0.01) => {
    calls.push(name);
    return Promise.resolve({ value, costUsd });
  };
  const models: AgentModels = {
    evaluate: (_, tenders) => paid(`evaluate ${tenders.map((t) => t.publicationNumber).join()}`, tenders.map((t) => judge(t.publicationNumber))),
    investigate: (_, t) => paid(`investigate ${t.publicationNumber}`, judge(t.publicationNumber)),
    ...options.models,
  };
  const store = openStore();
  if (listed.length > 0) store.tenders.saveList(listed, true, options.now ?? NOW);
  for (const t of listed) {
    const page = options.pages?.[t.publicationNumber];
    if (page !== null) store.tenders.savePage({ ...details(t.publicationNumber, t), ...page }, options.now ?? NOW);
  }
  const agent = new TendersAgent({
    store,
    models,
    checkpointer: openCheckpoints(),
    now: () => options.now ?? NOW,
    // The made-up costs are higher than real ones, so the budget is too.
    limits: { maxCostUsd: 0.5, ...options.limits },
    log: createLogger({ write: (line) => void lines.push(JSON.parse(line) as Record<string, unknown>) }),
  });
  return { agent, store, calls };
}

/** Publication numbers in the order the report shows them, read from its official links. */
const reported = ({ report }: { report: string | null }) =>
  [...(report ?? '').matchAll(/\]\(https:\/\/mr\.gov\.il\/\S+\/p\/(\d+)\)/g)].map((m) => m[1]);

describe('a run', () => {
  it('shows the model only tenders that passed the filter, and records what was removed', async () => {
    const { agent, store, calls } = setUp([tender('1'), tender('2', { status: 'closed' }), tender('3', { title: 'אספקת מסכים' })]);
    const state = await agent.start(profile, 'r1');
    expect(calls).toEqual(['evaluate 1', 'investigate 1']);
    expect(reported(state)).toEqual(['1']);
    expect(store.runs.getRun('r1')).toMatchObject({
      status: 'completed',
      report: state.report,
      metrics: { fetched: 2, removed: { excluded: 1 }, evaluated: 1, matched: 1, steps: 5 },
    });
    // One first look and one closer look.
    expect(store.runs.getRun('r1')?.metrics?.costUsd).toBeCloseTo(0.02);
  });

  it('does not judge or report the same tender in a second run', async () => {
    const results = [tender('1'), tender('2')];
    const models = { evaluate: (_: Profile, ts: readonly Tender[]) =>
      Promise.resolve({ value: ts.map((t) => judge(t.publicationNumber, t.publicationNumber === '1' ? 'match' : 'reject')), costUsd: 0 }) };
    const first = setUp(results, { models });
    expect(reported(await first.agent.start(profile))).toEqual(['1']);

    const second = setUp(results);
    const state = await second.agent.start(profile);
    expect(second.calls).toEqual([]);
    expect(state.report).toBeNull();
    expect(state.removed).toEqual({ already_decided: 2 });
    expect(renderResult(state, runMetrics(state), SYNC)).toBe('לא נמצאו מכרזים חדשים שמתאימים לפרופיל.\n\nהמכרזים נקראו מהאתר ב-26.12.2026, 07:00.');
  });

  describe('a match of the first look', () => {
    const closer = (verdict: Judgment['verdict']) => setUp([tender('1'), tender('2')], {
      models: {
        evaluate: () => Promise.resolve({ value: [judge('1', 'unclear'), judge('2')], costUsd: 0 }),
        investigate: (_, t) => Promise.resolve({ value: { ...judge(t.publicationNumber, t.publicationNumber === '2' ? verdict : 'match'), reason: 'מקרוב' }, costUsd: 0 }),
      },
    });

    it('is removed when the closer look rejects it', async () => {
      expect(reported(await closer('reject').agent.start(profile))).toEqual(['1']);
    });

    it('stands with the reason of the first look when the closer look cannot tell', async () => {
      const state = await closer('unclear').agent.start(profile);
      expect(reported(state)).toEqual(['1', '2']);
      expect(state.decisions['2']).toMatchObject({ verdict: 'match', decidedBy: 'evaluate', reason: 'סיבה' });
    });
  });

  describe('a hesitant rejection of the first look', () => {
    const weak = (score: number): Judgment => ({ ...judge('2', 'reject'), score });
    const closer = (score: number, verdict: Judgment['verdict'], maxCostUsd = 1) => setUp([tender('1'), tender('2')], {
      limits: { maxCostUsd },
      models: {
        evaluate: () => Promise.resolve({ value: [judge('1'), weak(score)], costUsd: 0 }),
        investigate: (_, t) => Promise.resolve({ value: { ...judge(t.publicationNumber, t.publicationNumber === '2' ? verdict : 'match'), reason: 'מקרוב' }, costUsd: 0.01 }),
      },
    });

    it('is shown when the closer look finds a match', async () => {
      expect(reported(await closer(HESITANT_SCORE, 'match').agent.start(profile))).toEqual(['1', '2']);
    });

    it('is shown as worth checking when the closer look cannot tell', async () => {
      const state = await closer(HESITANT_SCORE, 'unclear').agent.start(profile);
      expect(reported(state)).toEqual(['1', '2']);
      expect(state.decisions['2']).toMatchObject({ verdict: 'unclear', decidedBy: 'investigate' });
    });

    it('stays rejected when the closer look rejects it too', async () => {
      const state = await closer(HESITANT_SCORE, 'reject').agent.start(profile);
      expect(reported(state)).toEqual(['1']);
      expect(state.investigated).toEqual(['1', '2']);
    });

    it('gets no closer look when the rejection was plain', async () => {
      const state = await closer(HESITANT_SCORE - 1, 'match').agent.start(profile);
      expect(state.investigated).toEqual(['1']);
      expect(reported(state)).toEqual(['1']);
    });

    it('waits behind the matches, and is judged again in the next run when the budget ends first', async () => {
      const state = await closer(HESITANT_SCORE, 'match', 0.01).agent.start(profile);
      expect(state.investigated).toEqual(['1']);
      expect(reported(state)).toEqual(['1']);
      expect(runMetrics(state).undecided).toBe(1);
    });

    it('is judged again in the next run when its page was not saved yet', async () => {
      const { agent } = setUp([tender('1'), tender('2')], {
        pages: { '2': null },
        models: { evaluate: () => Promise.resolve({ value: [judge('1'), weak(HESITANT_SCORE)], costUsd: 0 }) },
      });
      const state = await agent.start(profile);
      expect(reported(state)).toEqual(['1']);
      expect(runMetrics(state).undecided).toBe(1);
    });

    it('stays rejected when the closer look gave a verdict that was withheld', async () => {
      const { agent } = setUp([tender('1'), tender('2')], {
        models: {
          evaluate: () => Promise.resolve({ value: [judge('1'), weak(HESITANT_SCORE)], costUsd: 0 }),
          investigate: (_, t) => Promise.resolve({ value: { ...judge(t.publicationNumber, t.publicationNumber === '2' ? 'unclear' : 'match'), reason: 'הוסר' }, costUsd: 0, ...(t.publicationNumber === '2' ? { problem: 'withheld' } : {}) }),
        },
      });
      const state = await agent.start(profile);
      expect(reported(state)).toEqual(['1']);
      expect(state.decisions['2']).toMatchObject({ verdict: 'reject', decidedBy: 'investigate', reason: 'סיבה', score: HESITANT_SCORE });
      expect(runMetrics(state).undecided).toBe(0);
    });
  });

  it('looks into an unclear tender before it decides', async () => {
    const { agent, calls } = setUp(
      [tender('1'), tender('2')],
      { models: { evaluate: () => Promise.resolve({ value: [judge('1', 'unclear'), judge('2', 'reject')], costUsd: 0 }) } },
    );
    const state = await agent.start(profile);
    expect(calls).toEqual(['investigate 1']);
    expect(reported(state)).toEqual(['1']);
  });

  it.each([{ maxCostUsd: 0.01 }, { maxSteps: 2 }])(
    'stops looking when %o runs out, and the next runs continue with the rest',
    async (limit) => {
      const listed = [tender('1'), tender('2'), tender('3')];
      for (const number of ['3', '2', '1']) {
        const { agent, calls } = setUp(listed, { limits: { evaluateBatch: 1, ...limit } });
        const state = await agent.start(profile);
        expect(calls).toEqual([`evaluate ${number}`]);
        expect(reported(state)).toEqual([number]);
        const left = Number(number) - 1;
        if (left > 0) expect(renderResult(state, runMetrics(state), SYNC)).toContain(`${left} מכרזים לא הוכרעו וייבדקו שוב בהרצה הבאה`);
      }
      const { agent, calls } = setUp(listed);
      expect((await agent.start(profile)).report).toBeNull();
      expect(calls).toEqual([]);
    },
  );

  it('judges every open tender of the site in one run with the default limits', async () => {
    const listed = Array.from({ length: 440 }, (_, i) => tender(String(1000 + i)));
    const { agent } = setUp(listed, {
      limits: DEFAULT_LIMITS,
      // $0.00006 a tender, as measured on 2026-12-25.
      models: { evaluate: (_, ts) => Promise.resolve({ value: ts.map((t) => judge(t.publicationNumber, 'reject')), costUsd: 0.0006 }) },
    });
    const state = await agent.start(profile);
    expect(new Set(state.evaluated).size).toBe(440);
    expect(state.costUsd).toBeLessThan(DEFAULT_LIMITS.maxCostUsd);
  });

  it('starts with tenders that no run asked about, before those that stay undecided', async () => {
    const listed = [tender('1'), tender('2'), tender('3')];
    const options = { limits: { evaluateBatch: 1, maxCostUsd: 0.01 } };
    const asked: string[] = [];
    for (let run = 0; run < 4; run += 1) {
      const { agent } = setUp(listed, {
        ...options,
        models: {
          evaluate: (_, [t]) => {
            asked.push(t?.publicationNumber ?? '');
            return Promise.resolve({ value: [], costUsd: 0.01 });
          },
        },
        now: new Date(NOW.getTime() + run * 60_000),
      });
      await agent.start(profile);
    }
    expect(asked).toEqual(['3', '2', '1', '3']);
  });

  it.each(['an unusable answer', 'a lost request'])('gives the others a closer look first after %s', async (how) => {
    const listed = [tender('1'), tender('2')];
    const evaluate: AgentModels['evaluate'] = (_, ts) =>
      Promise.resolve({ value: ts.map((t) => ({ ...judge(t.publicationNumber, 'unclear'), score: t.publicationNumber === '2' ? 90 : 40 })), costUsd: 0 });
    const first = setUp(listed, {
      limits: { maxCostUsd: 0.01 },
      models: {
        evaluate,
        investigate: () => {
          first.store.runs.setPendingCost('r1', 0.01);
          return how === 'a lost request' ? Promise.reject(new Error('lost')) : Promise.resolve({ value: null, costUsd: 0.01 });
        },
      },
    });
    await first.agent.start(profile, 'r1').catch(() => setUp(listed).agent.resume('r1'));
    expect(first.store.runs.getRun('r1')?.status).toBe('completed');
    const second = setUp(listed, { models: { evaluate } });
    await second.agent.start(profile);
    expect(second.calls).toEqual(['investigate 1', 'investigate 2']);
    expect(second.store.matches.lastAsked(profile.id).size).toBe(0);
  });

  it('works through a backlog over several days, also when new tenders keep coming', async () => {
    const backlog = Array.from({ length: 60 }, (_, i) => tender(String(1000 + i)));
    const asked: string[] = [];
    for (let day = 0; day < 5; day += 1) {
      // The new ones are updated last, so they come first in the list.
      const fresh = Array.from({ length: 5 * day }, (_, i) => tender(String(2000 + i), { updatedOn: '2026-12-26' }));
      const { agent } = setUp([...backlog, ...fresh], {
        limits: { maxCostUsd: 0.02 },
        now: new Date(NOW.getTime() + day * 24 * 60 * 60_000),
        models: {
          evaluate: (_, ts) => {
            asked.push(...ts.map((t) => t.publicationNumber));
            return Promise.resolve({ value: ts.map((t) => judge(t.publicationNumber, 'reject')), costUsd: 0.01 });
          },
        },
      });
      const state = await agent.start(profile);
      expect(state.costUsd).toBeCloseTo(day < 4 ? 0.02 : 0.01);
      if (day === 0) expect(renderResult(state, runMetrics(state), SYNC)).toContain('40 מכרזים לא הוכרעו');
    }
    expect(asked).toHaveLength(80);
    expect(new Set(asked).size).toBe(80);
  });

  describe('when the provider refuses a request as wrong', () => {
    const wrong = () => Promise.reject(Object.assign(new Error('400 invalid prompt'), { status: 400 }));
    /** Refuses every request that is about one of these tenders. */
    const refusing = (...bad: string[]): Partial<AgentModels> => ({
      evaluate: (_, ts) =>
        ts.some((t) => bad.includes(t.publicationNumber))
          ? wrong()
          : Promise.resolve({ value: ts.map((t) => judge(t.publicationNumber)), costUsd: 0.01 }),
    });
    const listed = ['1', '2', '3', '4', '5'].map((n) => tender(n));

    it('leaves out only the tender it refuses, on that day and on the next one', async () => {
      const options = { limits: { evaluateBatch: 3 }, models: refusing('4') };
      const first = setUp(listed, options);
      const state = await first.agent.start(profile);
      expect(reported(state).sort()).toEqual(['1', '2', '3', '5']);
      expect(state.problems).toEqual([expect.stringContaining('refused the request about 4')]);
      expect(renderResult(state, runMetrics(state), SYNC)).toContain('1 מכרזים לא הוכרעו');

      const nextDay = { ...options, now: new Date(NOW.getTime() + 24 * 60 * 60_000) };
      const second = await setUp([...listed, tender('6')], nextDay).agent.start(profile);
      expect(reported(second)).toEqual(['6']);
      expect(second.evaluated).toEqual(['6', '4']);
      // A day with nothing new is not a failure either.
      expect((await setUp([...listed, tender('6')], nextDay).agent.start(profile)).report).toBeNull();
    });

    it.each([[3, listed], [10, listed], [10, [tender('1')]]])('fails when it refuses every tender, with %i in a batch', async (evaluateBatch, all) => {
      const { agent, store } = setUp(all, { limits: { evaluateBatch }, models: { evaluate: wrong } });
      await expect(agent.start(profile, 'r1')).rejects.toThrow('400');
      expect(store.runs.getRun('r1')?.status).toBe('failed');
    });

    it('fails when it starts to refuse everything in the middle of a run', async () => {
      const { agent } = setUp(listed, { limits: { evaluateBatch: 2 }, models: refusing('1', '2', '3') });
      await expect(agent.start(profile)).rejects.toThrow('400');
    });

    it('leaves a tender undecided when its closer look is refused', async () => {
      const { agent } = setUp(listed.slice(0, 2), {
        models: {
          evaluate: (_, ts) => Promise.resolve({ value: ts.map((t) => judge(t.publicationNumber, 'unclear')), costUsd: 0 }),
          investigate: (_, t) => (t.publicationNumber === '1' ? wrong() : Promise.resolve({ value: judge('2'), costUsd: 0 })),
        },
      });
      expect(reported(await agent.start(profile))).toEqual(['2']);
    });

    it.each([401, 403, 404])('still fails at once after a %i', async (status) => {
      let asked = 0;
      const evaluate = () => {
        asked += 1;
        return Promise.reject(Object.assign(new Error('no'), { status }));
      };
      await expect(setUp(listed, { models: { evaluate } }).agent.start(profile)).rejects.toThrow('no');
      expect(asked).toBe(1);
    });
  });

  it('looks into the most promising unclear tender first, and into the others in the next run', async () => {
    const listed = [tender('1'), tender('2'), tender('3')];
    const scores: Record<string, number> = { 1: 40, 2: 90, 3: 60 };
    const models: Partial<AgentModels> = {
      evaluate: (_, ts) =>
        Promise.resolve({ value: ts.map((t) => ({ ...judge(t.publicationNumber, 'unclear'), score: scores[t.publicationNumber] ?? 0 })), costUsd: 0 }),
    };
    const first = setUp(listed, { limits: { maxCostUsd: 0.015 }, models });
    await first.agent.start(profile);
    expect(first.calls).toEqual(['investigate 2', 'investigate 3']);
    const second = setUp(listed, { models });
    await second.agent.start(profile);
    expect(second.calls).toEqual(['investigate 1']);
  });

  it('ignores answers that are invalid or about another tender, and asks again in the next run', async () => {
    const { agent, store } = setUp(
      [tender('1'), tender('2')],
      { models: { evaluate: () => Promise.resolve({ value: [judge('9'), null as unknown as Judgment, { ...judge('1'), score: 700 }], costUsd: 0 }) } },
    );
    const state = await agent.start(profile);
    expect(state.report).toBeNull();
    expect(state.problems.join('\n')).toMatch(/9, which was not asked[^]*invalid answer «null»[^]*invalid answer .*700[^]*no answer about 2/);
    expect(store.matches.decidedNumbers(profile).size).toBe(0);
  });

  it('records why a model gave no answer, counts its cost, and leaves the tender for the next run', async () => {
    const lost = { costUsd: 0.1, problem: 'the model refused' };
    const { agent, store } = setUp(
      [tender('1'), tender('2')],
      {
        models: {
          evaluate: () => Promise.resolve({ value: [judge('1', 'unclear')], costUsd: 0 }),
          investigate: () => Promise.resolve({ value: null, ...lost }),
        },
      },
    );
    const state = await agent.start(profile);
    expect(state.problems).toEqual([
      'evaluate: no answer about 2',
      'investigate: the model refused',
      'investigate: no answer about 1',
    ]);
    expect(state.costUsd).toBeCloseTo(0.1);
    expect(renderResult(state, runMetrics(state), SYNC)).toMatch(/^ההרצה לא הושלמה: 2 מכרזים לא הוכרעו וייבדקו שוב בהרצה הבאה/);
    expect(state.report).toBeNull();
    expect(store.matches.decidedNumbers(profile).size).toBe(0);
  });

  it('shows an unclear tender once when its page fails on a second day', async () => {
    const day = (n: number) => new Date(NOW.getTime() + n * 86_400_000);
    const evaluate: AgentModels['evaluate'] = (_, ts) =>
      Promise.resolve({ value: ts.map((t) => judge(t.publicationNumber, 'unclear')), costUsd: 0 });
    const run = (n: number, failed = true) => {
      const { agent, store } = setUp([tender('1')], { models: { evaluate }, pages: { 1: null }, now: day(n) });
      if (failed) store.tenders.pageFailed('1', day(n));
      return agent.start(profile);
    };
    expect((await run(-1, false)).report).toBeNull();
    // Its first failure, although it was listed before.
    const first = await run(0);
    expect(first.report).toBeNull();
    expect(runMetrics(first).undecided).toBe(1);

    const second = await run(1);
    expect(reported(second)).toEqual(['1']);
    expect(second.report).toContain('עמוד המכרז לא נפתח');
    expect(runMetrics(second).undecided).toBe(0);

    const third = await run(2);
    expect(third.evaluated).toEqual([]);
    expect(third.report).toBeNull();
  });

  it('says how many open tenders have no deadline, only together with a report', async () => {
    const listed = [tender('1'), tender('2', { deadline: null })];
    const line = 'בלי מועד אחרון להגשה: 1.';
    const first = await setUp(listed).agent.start(profile);
    expect(renderResult(first, runMetrics(first), SYNC)).toContain(line);
    const second = await setUp(listed).agent.start(profile);
    expect(renderResult(second, runMetrics(second), SYNC)).not.toContain(line);
  });

  it('leaves an unclear tender undecided when its page is not saved or shows it as closed', async () => {
    const { agent, store, calls } = setUp(
      [tender('1'), tender('2')],
      {
        models: { evaluate: () => Promise.resolve({ value: [judge('1', 'unclear')], costUsd: 0 }) },
        pages: { 1: null, 2: { status: 'cancelled' } },
      },
    );
    const state = await agent.start(profile);
    expect(state.investigated).toEqual(['1']);
    expect(state.problems).toEqual(['investigate: the page of 1 was not saved yet']);
    expect(calls).toEqual([]);
    expect(store.matches.decidedNumbers(profile).size).toBe(0);
  });
});

it.each([[0.96, 96], [0.01, 1], [87.5, 88], [1, 1], [0, 0]])('reads a score of %d as %d', (score, read) => {
  expect(JudgmentSchema.parse({ ...judge('1'), score }).score).toBe(read);
});

describe('two profiles over the same real page and one database', () => {
  const page = parseSearchPage(readFileSync('tests/fixtures/mr-gov-il/search-page-1.html', 'utf8')).tenders;

  it('sends each its own tenders, and hands the profile unchanged to the model', async () => {
    const seen: Record<string, string[]> = {};
    for (const name of ['software', 'medical-supplies']) {
      const loaded = loadProfile(`profiles/${name}.json`);
      const { agent } = setUp(
        page,
        {
          models: {
            evaluate: (given, tenders) => {
              expect(given).toEqual(loaded);
              (seen[name] ??= []).push(...tenders.map((t) => t.publicationNumber));
              return Promise.resolve({ value: tenders.map((t) => judge(t.publicationNumber)), costUsd: 0 });
            },
          },
        },
      );
      await agent.start(loaded);
    }
    const software = new Set(seen['software']);
    const medical = new Set(seen['medical-supplies']);
    const laptops = '4000626738';
    const sportsEquipment = '4000624161';
    const cyberResponse = '4000627050';
    const skinCream = '4000622313';
    expect([laptops, sportsEquipment, cyberResponse, skinCream].map((n) => [software.has(n), medical.has(n)])).toEqual([
      [false, false],
      [false, true],
      [true, false],
      [true, true],
    ]);
  });
});

describe('a tender that changed after it was decided', () => {
  const verdict = (v: Judgment['verdict']): Partial<AgentModels> => ({
    evaluate: (_, ts) => Promise.resolve({ value: ts.map((t) => judge(t.publicationNumber, v)), costUsd: 0 }),
  });
  const evaluated = (calls: string[]) => calls.filter((c) => c.startsWith('evaluate'));

  it('is judged again after a rejection only when the model would see something new', async () => {
    await setUp([tender('1'), tender('2')], { models: verdict('reject') }).agent.start(profile);
    const extended = tender('1', { deadline: '2027-02-28T10:00:00.000Z', updatedOn: '2026-12-26' });
    const renamed = tender('2', { title: 'פיתוח אתר' });
    const second = setUp([extended, renamed]);
    expect(reported(await second.agent.start(profile))).toEqual(['2']);
    expect(evaluated(second.calls)).toEqual(['evaluate 2']);
  });

  it('is judged again after a closer look when its page lists another document', async () => {
    const results = [tender('1')];
    const reject: Partial<AgentModels> = {
      ...verdict('unclear'),
      investigate: () => Promise.resolve({ value: judge('1', 'reject'), costUsd: 0 }),
    };
    await setUp(results, { models: reject }).agent.start(profile);
    const same = setUp(results, { models: reject });
    expect((await same.agent.start(profile)).evaluated).toEqual([]);
    const document = { name: 'מפרט', description: null, publishedAt: null, url: 'https://mr.gov.il/x' };
    const changed = setUp(results, { models: reject, pages: { 1: { documents: [document] } } });
    expect((await changed.agent.start(profile)).investigated).toEqual(['1']);
  });

  it('is reported once more with its new deadline, without a model', async () => {
    await setUp([tender('1')]).agent.start(profile);
    const results = [tender('1', { deadline: '2027-02-28T10:00:00.000Z' })];
    const second = setUp(results);
    const state = await second.agent.start(profile, 'r2');
    expect(evaluated(second.calls)).toEqual([]);
    expect(state.report).toMatch(/^## עדכונים במכרזים שכבר דווחו \(1\)/);
    expect(state.report).toContain('- מועד אחרון להגשה: 28.02.2027, 12:00 (קודם: 31.01.2027, 12:00)');
    expect(second.store.runs.getRun('r2')?.report).toBe(state.report);
    expect((await setUp(results).agent.start(profile)).report).toBeNull();
  });

  it('is reported once when it left the list before its deadline, and not after it', async () => {
    const soon = tender('2', { deadline: '2026-12-27T10:00:00.000Z' });
    await setUp([tender('1'), soon]).agent.start(profile);
    const later = new Date('2026-12-28T05:00:00Z');
    const results = [tender('3', { status: 'closed' })];
    const state = await setUp(results, { now: later }).agent.start(profile);
    expect(reported(state)).toEqual(['1']);
    expect(state.report).toContain('אינו מופיע עוד כפתוח להגשה, אף שהמועד האחרון שדווח היה 31.01.2027, 12:00');
    expect((await setUp(results, { now: later }).agent.start(profile)).report).toBeNull();
  });
});

describe('a sync during a run', () => {
  it('decides the deadline that the report shows', async () => {
    const deadline = '2027-01-05T10:00:00.000Z';
    const { agent, store } = setUp([tender('1')], {
      models: {
        evaluate: () => {
          store.tenders.saveList([tender('1', { deadline })], true, NOW);
          return Promise.resolve({ value: [judge('1')], costUsd: 0 });
        },
      },
    });
    expect((await agent.start(profile)).report).toContain('05.01.2027, 12:00');
    expect(store.matches.changedSinceReported(profile, NOW)).toEqual([]);
  });
});

describe('a run that failed', () => {
  const results = [tender('1'), tender('2')];
  /** Judges tender 2 and then fails on tender 1. */
  async function failHalfway() {
    let batches = 0;
    const first = setUp(results, {
      limits: { evaluateBatch: 1 },
      models: {
        evaluate: () => {
          batches += 1;
          return batches === 1 ? Promise.resolve({ value: [judge('2')], costUsd: 0.2 }) : Promise.reject(new Error('model is down'));
        },
      },
    });
    await expect(first.agent.start(profile, 'r1')).rejects.toThrow('model is down');
    return first;
  }

  it('continues from the last finished step after the files are opened again', async () => {
    const { store } = await failHalfway();
    expect(store.runs.getRun('r1')).toMatchObject({ status: 'failed', error: 'Error: model is down' });
    expect(store.runs.getRun('r1')?.metrics?.costUsd).toBeCloseTo(0.2);

    const second = setUp(results);
    const state = await second.agent.resume('r1');
    expect(second.calls[0]).toBe('evaluate 1');
    expect(second.calls.slice(1).sort()).toEqual(['investigate 1', 'investigate 2']);
    expect(reported(state)).toEqual(['1', '2']);
    expect(store.runs.getRun('r1')).toMatchObject({ status: 'completed', error: null });
    await expect(second.agent.resume('r1')).rejects.toThrow(/No unfinished run/);
  });

  describe('with a budget of $0.10', () => {
    const tenders = [tender('1'), tender('2'), tender('3'), tender('4')];
    const judged = (_: Profile, ts: readonly Tender[]) =>
      Promise.resolve({ value: ts.map((t) => judge(t.publicationNumber)), costUsd: 0.02 });

    /** Pays $0.02 for tender 4, and loses a request about tender 3. Then resumes. */
    async function loseAndResume(highestCostUsd: number) {
      let batches = 0;
      const first = setUp(tenders, {
        limits: { evaluateBatch: 1, maxCostUsd: 0.1 },
        models: {
          evaluate: (p, ts) => {
            batches += 1;
            first.store.runs.setPendingCost('r1', batches === 1 ? 0.03 : highestCostUsd);
            return batches === 1 ? judged(p, ts) : Promise.reject(new Error('lost'));
          },
        },
      });
      await expect(first.agent.start(profile, 'r1')).rejects.toThrow('lost');
      // The closer looks are free here, so that the cost is the cost of the first looks alone.
      const free = (_: Profile, t: Tender) => Promise.resolve({ value: judge(t.publicationNumber), costUsd: 0 });
      const second = setUp(tenders, { limits: { evaluateBatch: 10, maxCostUsd: 5 }, models: { evaluate: judged, investigate: free } });
      return second.agent.resume('r1');
    }

    it('keeps that budget when it is resumed, and counts nothing for a request that cost nothing', async () => {
      const state = await loseAndResume(0);
      expect(state.limits.maxCostUsd).toBe(0.1);
      expect(state.evaluated).toEqual(['4', '3', '2', '1']);
      expect(state.costUsd).toBeCloseTo(0.08);
    });

    it('counts the most that a lost request can have cost', async () => {
      const state = await loseAndResume(0.06);
      expect(state.evaluated).toEqual(['4', '3']);
      expect(state.costUsd).toBeCloseTo(0.1);
    });

    it('pays for nothing more when the lost request can have used the budget, and reports what it has', async () => {
      const state = await loseAndResume(0.08);
      expect(state.evaluated).toEqual(['4']);
      expect(reported(state)).toEqual(['4']);
      expect(renderResult(state, runMetrics(state), SYNC)).toContain('3 מכרזים לא הוכרעו');
    });

    it('counts an answer that arrived but could not be saved', async () => {
      const first = setUp(tenders, {
        limits: { maxCostUsd: 0.1 },
        models: {
          evaluate: (p, ts) => {
            first.store.runs.setPendingCost('r1', 0.03);
            vi.spyOn(SqliteSaver.prototype, 'put').mockRejectedValue(new Error('disk full'));
            return judged(p, ts);
          },
        },
      });
      await expect(first.agent.start(profile, 'r1')).rejects.toThrow('disk full');
      vi.restoreAllMocks();
      const state = await setUp(tenders, { models: { evaluate: judged } }).agent.resume('r1');
      expect(state.costUsd).toBeGreaterThanOrEqual(0.04);
      expect(reported(state)).toEqual(['1', '2', '3', '4']);
    });

    it('fails when the first request can have used the budget, because nothing was judged', async () => {
      const first = setUp(tenders, {
        limits: { maxCostUsd: 0.04 },
        models: {
          evaluate: () => {
            first.store.runs.setPendingCost('r1', 0.05);
            return Promise.reject(new Error('lost'));
          },
        },
      });
      await expect(first.agent.start(profile, 'r1')).rejects.toThrow('lost');
      const second = setUp(tenders);
      await expect(second.agent.resume('r1')).rejects.toThrow('Start a new run');
      expect(second.calls).toEqual([]);
      expect(second.store.runs.getRun('r1')?.status).toBe('failed');
    });
  });

  it('starts over with the same profile and budget when it failed before anything was saved', async () => {
    const first = setUp(results, { limits: { maxCostUsd: 0.3 } });
    vi.spyOn(SqliteSaver.prototype, 'put').mockRejectedValue(new Error('disk full'));
    await expect(first.agent.start(profile, 'r1')).rejects.toThrow('disk full');
    vi.restoreAllMocks();
    const state = await setUp(results).agent.resume('r1');
    expect(state.limits.maxCostUsd).toBe(0.3);
    expect(reported(state)).toEqual(['1', '2']);
  });

  it('does not repeat what another run reported meanwhile', async () => {
    await failHalfway();
    const other = setUp(results);
    expect(reported(await other.agent.start(profile, 'r2'))).toEqual(['1', '2']);

    const resumed = setUp(results);
    const state = await resumed.agent.resume('r1');
    expect(resumed.calls.filter((c) => c.startsWith('evaluate'))).toEqual([]);
    expect(state.report).toBeNull();
  });

  it('neither judges nor reports a tender whose deadline passed, and does not mark it as seen', async () => {
    await failHalfway();
    const late = setUp(results, { now: new Date('2027-03-01T05:00:00Z') });
    const state = await late.agent.resume('r1');
    expect(late.calls.filter((c) => c.startsWith('evaluate'))).toEqual([]);
    expect(state.report).toBeNull();
    expect(late.store.matches.decidedNumbers(profile).size).toBe(0);
  });
});

describe('the log of a run', () => {
  const brief = () => lines.map((l) => [l['step'], l['msg']].filter(Boolean).join(': '));

  it('says when each step started, how long it took and what it cost', async () => {
    const { agent } = setUp([tender('1')]);
    await agent.start(profile, 'r1');
    const steps = ['filter', 'evaluate', 'investigate', 'compose_report', 'persist'];
    expect(brief()).toEqual([
      'run started',
      ...steps.flatMap((step) => [`${step}: step started`, `${step}: step finished`]),
      'run finished',
    ]);
    expect(new Set(lines.map((l) => l['runId']))).toEqual(new Set(['r1']));
    expect(lines.find((l) => l['step'] === 'evaluate' && l['msg'] === 'step finished')).toEqual({
      level: 'info', time: expect.stringMatching(/^\d{4}-.*Z$/) as string, runId: 'r1', step: 'evaluate',
      ms: expect.any(Number) as number, costUsd: 0.01, msg: 'step finished',
    });
    expect(lines.at(-1)).toMatchObject({ matched: 1, steps: 5, costUsd: 0.02 });
  });

  it('ends at the step that hangs', async () => {
    const { agent } = setUp([tender('1')], { models: { evaluate: () => new Promise(() => {}) } });
    void agent.start(profile);
    await vi.waitFor(() => expect(brief().at(-1)).toBe('evaluate: step started'));
  });

  it('names the step that failed, and why', async () => {
    const { agent } = setUp([tender('1')], { models: { evaluate: () => Promise.reject(new Error('model is down')) } });
    await expect(agent.start(profile)).rejects.toThrow('model is down');
    expect(brief().slice(-3)).toEqual(['evaluate: step started', 'evaluate: step failed', 'run failed']);
    expect(lines.at(-2)).toMatchObject({ level: 'error', err: { type: 'Error', message: 'model is down' } });
  });

  it('leaves out what a model wrote, also in place of a publication number', async () => {
    const reason = 'דנה כהן: נדרש ניסיון של 5 שנים';
    const answers = [judge('דנה כהן'), { ...judge('1'), score: 700, reason }];
    // Through the real questions too, because they write problems of their own.
    const real = createAgentModels(<T>() =>
      Promise.resolve({ value: { judgments: [{ ...judge('דנה כהן'), reason }, ...answers] } as T, costUsd: 0 }));
    const { agent } = setUp([tender('1')], { models: { evaluate: (p, ts) => real.evaluate(p, ts) } });
    const state = await agent.start(profile);
    expect(state.problems.join()).toContain('דנה כהן');
    expect(JSON.stringify(lines)).toMatch(/«…»: withheld[^]*answer about «…», which was not asked/);
    expect(JSON.stringify(lines)).not.toContain('דנה');
  });

  it('warns about a problem that did not stop the run', async () => {
    const { agent } = setUp([tender('1')], { models: { evaluate: () => Promise.resolve({ value: [], costUsd: 0 }) } });
    await agent.start(profile);
    expect(lines.filter((l) => l['level'] === 'warn')).toMatchObject([{ step: 'evaluate', problem: 'evaluate: no answer about 1' }]);
  });
});

describe('the saved state of runs', () => {
  it('is deleted a week after a run finished, and kept for a run that can be resumed', async () => {
    const at = (day: string) => new Date(`2026-12-${day}T05:00:00Z`);
    const results = [tender('1')];
    await setUp(results, { now: at('10') }).agent.start(profile, 'old');
    await expect(
      setUp([tender('2')], { now: at('10'), models: { evaluate: () => Promise.reject(new Error('x')) } }).agent.start(profile, 'failed'),
    ).rejects.toThrow('x');
    await setUp(results, { now: at('15') }).agent.start(profile, 'recent');
    const { store } = setUp([]);
    const last = setUp(results, { now: at('18') });
    await last.agent.start(profile, 'last');

    const saver = openCheckpoints();
    const saved = async (id: string) => (await saver.getTuple({ configurable: { thread_id: id } })) !== undefined;
    expect(await Promise.all(['old', 'failed', 'recent', 'last'].map(saved))).toEqual([false, true, true, true]);
    expect(store.runs.getRun('old')).toMatchObject({ status: 'completed' });
  });
});

describe('two runs at the same time', () => {
  it('refuses the second one before it pays, and allows it after the first ended', async () => {
    const results = [tender('1')];
    let finishFirst = () => {};
    const judging = new Promise<void>((resolve) => (finishFirst = resolve));
    const first = setUp(results, {
      models: { evaluate: () => judging.then(() => ({ value: [judge('1')], costUsd: 0 })) },
    });
    const second = setUp(results);
    const running = first.agent.start(profile, 'r1');
    await expect(second.agent.start(profile, 'r2')).rejects.toThrow(/Another run is still working/);
    await expect(second.agent.resume('r1')).rejects.toThrow(/Another run is still working/);
    expect(second.calls).toEqual([]);
    expect(second.store.runs.getRun('r2')).toBeNull();

    finishFirst();
    expect(reported(await running)).toEqual(['1']);
    expect((await second.agent.start(profile, 'r2')).report).toBeNull();
  });

  it('can resume a run whose process crashed', async () => {
    const { agent, store } = setUp([tender('1')], { models: { evaluate: () => Promise.reject(new Error('x')) } });
    await expect(agent.start(profile, 'r1')).rejects.toThrow('x');
    store.runs.reopenRun('r1');
    expect(store.runs.getRun('r1')?.status).toBe('running');
    expect(reported(await setUp([tender('1')]).agent.resume('r1'))).toEqual(['1']);
  });
});

describe('tracing', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each(['LANGSMITH_TRACING', 'LANGSMITH_TRACING_V2', 'LANGCHAIN_TRACING', 'LANGCHAIN_TRACING_V2'])(
    'keeps the agent from starting when %s is on',
    (name) => {
      vi.stubEnv(name, 'true');
      expect(() => setUp([])).toThrow(name);
    },
  );
});

describe('interrupt() with the SQLite checkpointer', () => {
  it('waits for approval across processes, and does the approved step once', async () => {
    let sent = 0;
    const build = () =>
      new StateGraph(new StateSchema({ sent: z.boolean().default(false) }))
        .addNode('approve', () => new Command({ goto: interrupt<string, boolean>('send?') ? 'send' : END }), { ends: ['send', END] })
        .addNode('send', () => {
          sent += 1;
          return { sent: true };
        })
        .addEdge(START, 'approve')
        .addEdge('send', END)
        .compile({ checkpointer: openCheckpoints() });
    const config = (id: string) => ({ configurable: { thread_id: id } });

    await build().invoke({}, config('yes'));
    await build().invoke({}, config('no'));
    expect(sent).toBe(0);
    expect(await build().invoke(new Command({ resume: false }), config('no'))).toMatchObject({ sent: false });
    expect(sent).toBe(0);
    expect(await build().invoke(new Command({ resume: true }), config('yes'))).toMatchObject({ sent: true });
    expect(sent).toBe(1);
  });
});
