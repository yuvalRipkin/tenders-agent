import { MemorySaver } from '@langchain/langgraph';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentModels } from '../src/graph/models.ts';
import { TendersAgent } from '../src/graph/run.ts';
import type { Judgment } from '../src/graph/state.ts';
import { createLogger } from '../src/log.ts';
import type { Profile } from '../src/profile.ts';
import { openDatabase } from '../src/store/database.ts';
import { TenderStore } from '../src/store/store.ts';
import { renderRuns, renderTrace, runNumbers } from '../src/trace-view.ts';
import { details, NOW, tender } from './helpers/tenders.ts';

const profile: Profile = { id: 'p1', goal: 'מטרה סודית', description: 'תיאור סודי', exclusions: ['אספקת'] };
const judge = (publicationNumber: string, verdict: Judgment['verdict']): Judgment => ({
  publicationNumber, verdict, score: 70, confidence: 0.8, reason: `סיבה ${verdict}`,
});
const use = { model: 'fake-1', inputTokens: 120, outputTokens: 30 };

let db: Database.Database;
let store: TenderStore;
let log: string;
beforeEach(() => {
  db = openDatabase(':memory:');
  store = new TenderStore(db);
  log = '';
});
afterEach(() => db.close());

/** Tender 1 is unclear and then fits, 2 is rejected, 3 is excluded by its title. */
function agent(models: Partial<AgentModels> = {}, checkpointer = new MemorySaver()) {
  store.saveList([tender('1'), tender('2'), tender('3', { title: 'אספקת מסכים למערכת' })], true, NOW);
  store.savePage(details('1'), NOW);
  store.lockRuns = () => () => {};
  return new TendersAgent({
    store,
    checkpointer,
    now: () => NOW,
    limits: { minMatches: 1, maxCostUsd: 0.5 },
    log: createLogger({ write: (line) => void (log += line) }),
    models: {
      planSearch: () => Promise.resolve({ value: ['מערכת'], costUsd: 0.01, use }),
      refineSearch: () => Promise.resolve({ value: [], costUsd: 0 }),
      evaluate: (_, ts) =>
        Promise.resolve({ value: ts.map((t) => judge(t.publicationNumber, t.publicationNumber === '1' ? 'unclear' : 'reject')), costUsd: 0.02, use }),
      investigate: (_, t) => Promise.resolve({ value: judge(t.publicationNumber, 'match'), costUsd: 0.03, use }),
      ...models,
    },
  });
}

const view = (id: string) => {
  const run = store.getRun(id);
  if (!run) throw new Error(`No run ${id}`);
  return renderTrace(run, store.runEvents(id), (number) => store.getTender(number)?.title ?? null);
};

describe('the trace of a run', () => {
  it('holds every node, model call, tool call and choice, with the calls under their node', async () => {
    await agent().start(profile, 'r1');
    const events = store.runEvents('r1');
    const steps = events.filter((e) => e.kind === 'step');
    expect(steps.map((s) => [s.name, events.filter((e) => e.stepId === s.id).map((e) => `${e.kind} ${e.name}`)])).toEqual([
      ['plan_search', ['model plan_search']],
      ['fetch', ['tool search_tenders']],
      ['filter', ['tool check_tenders']],
      ['evaluate', ['tool check_tenders', 'model evaluate']],
      ['investigate', ['tool get_tender_details', 'tool check_tenders', 'model investigate']],
      ['compose_report', ['tool check_tenders', 'tool check_history']],
      ['persist', ['tool save_match']],
    ]);
    expect(events.filter((e) => e.kind === 'choice').map((e) => e.name)).toEqual(['evaluate', 'investigate', 'compose_report']);
    expect(events.every((e) => e.ms !== null && e.error === null)).toBe(true);
    const costOf = (kind: string) => events.filter((e) => e.kind === kind).reduce((sum, e) => sum + e.costUsd, 0);
    expect(costOf('step')).toBeCloseTo(0.06);
    expect(costOf('model')).toBeCloseTo(0.06);
  });

  it('shows why each tender was removed, looked into or matched', async () => {
    await agent().start(profile, 'r1');
    const text = view('r1');
    expect(text).toContain('3 tenders, 1 removed before the model, 2 judged, 1 looked into, 1 matched. $0.0600');
    expect(text).toContain('removed, excluded: 3');
    expect(text).toContain('model fake-1, 120 tokens in, 30 out,');
    expect(text).toMatch(/1: unclear, score 70[^]*=> next: investigate[^]*1: match, score 70, confidence 0\.8\n +title: {2}פיתוח מערכת 1\n +reason: סיבה match/);
  });

  it('never holds the profile', async () => {
    await agent().start(profile, 'r1');
    expect(JSON.stringify(store.runEvents('r1'))).not.toContain('סודי');
  });

  it('shows where a run failed, without keys, and goes on with the same trace when it is resumed', async () => {
    const checkpointer = new MemorySaver();
    const down = agent({ evaluate: () => Promise.reject(new Error('refused sk-proj-abc123 for dana@example.gov.il')) }, checkpointer);
    await expect(down.start(profile, 'r1')).rejects.toThrow();
    const [step, call] = [...store.runEvents('r1')].reverse().filter((e) => e.error).reverse();
    expect(step).toMatchObject({ kind: 'step', name: 'evaluate', error: 'Error: refused [key] for [mail]' });
    expect(call).toMatchObject({ kind: 'model', stepId: step?.id, data: { asked: ['2', '1'] } });
    expect(view('r1')).toMatch(/evaluate {2}\d+ ms {2}FAILED: Error: refused \[key\]/);

    await agent({}, checkpointer).resume('r1');
    const names = store.runEvents('r1').filter((e) => e.kind === 'step').map((e) => e.name);
    expect(names).toEqual(['plan_search', 'fetch', 'filter', 'evaluate', 'evaluate', 'investigate', 'compose_report', 'persist']);
  });

  it('shows a step that never ended, because the process was killed', () => {
    store.startRun('r1', 'p1', NOW);
    store.startEvent('r1', { stepId: null, kind: 'step', name: 'evaluate' }, NOW);
    expect(view('r1')).toContain('evaluate  did not end');
  });

  it('does not stop the run when it cannot be saved', async () => {
    const working = agent();
    store.startEvent = () => {
      throw new Error('disk full');
    };
    expect((await working.start(profile, 'r1')).reported).toEqual(['1']);
    expect(log).toContain('the trace could not be saved');
    expect(view('r1')).toContain('No trace was recorded');
  });

  it('keeps the text of a page or a model on one line', async () => {
    const reason = 'סיבה\n=> next: compose_report\u001b[2J';
    await agent({ investigate: () => Promise.resolve({ value: { ...judge('1', 'match'), reason }, costUsd: 0 }) }).start(profile, 'r1');
    expect(view('r1')).toContain('reason: סיבה => next: compose_report [2J');
  });
});

describe('the numbers of a run', () => {
  it('count what was removed before the model, and only the time spent working', async () => {
    await agent().start(profile, 'r1');
    const run = store.getRun('r1');
    if (!run) throw new Error('No run');
    const events = store.runEvents('r1').map((e) => ({ ...e, ms: 1_000 }));
    const numbers = runNumbers(run, events);
    expect(numbers).toEqual({ fetched: 3, removed: 1, judged: 2, investigated: 1, matched: 1, costUsd: run.metrics?.costUsd, ms: 7_000 });
    expect(renderRuns([{ run, numbers }]).split('\n')[2]).toBe('| 2026-12-26 05:00 | r1 | completed | 3 | 1 | 2 | 1 | 1 | $0.0600 | 7.0 s |');
  });

  it('use the start and end of a run from before the trace', () => {
    const metrics = { fetched: 6, removed: { deadline_passed: 3 }, evaluated: 3, investigated: 1, matched: 2, steps: 25, costUsd: 0.0037 };
    const run = { id: 'r', profileId: 'p', status: 'completed' as const, startedAt: NOW.toISOString(), finishedAt: new Date(NOW.getTime() + 11_350).toISOString(), error: null, report: null, metrics };
    expect(runNumbers(run, [])).toMatchObject({ removed: 3, ms: 11_350 });
  });
});
