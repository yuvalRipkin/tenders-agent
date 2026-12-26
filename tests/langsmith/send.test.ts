import { MemorySaver } from '@langchain/langgraph';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TendersAgent } from '../../src/graph/run.ts';
import { langSmithFromEnvironment, sendTraces } from '../../src/langsmith/send.ts';
import type { Span } from '../../src/langsmith/spans.ts';
import { createLogger } from '../../src/log.ts';
import { createAgentModels } from '../../src/models/agent-models.ts';
import { payment, type AskModel } from '../../src/models/ask.ts';
import { profileVersion, type Profile } from '../../src/profile.ts';
import { openDatabase } from '../../src/store/database.ts';
import { Store } from '../../src/store/store.ts';
import { details, NOW, tender } from '../helpers/tenders.ts';

const profile: Profile = { id: 'p1', goal: 'SECRET goal', description: 'SECRET description', exclusions: ['SECRET-word'] };
const settings = { apiKey: 'test-key', endpoint: 'https://eu.api.smith.langchain.com', project: 'tests' };
const choice = { model: 'fake-1', effort: 'low', price: { input: 1, cachedInput: 0.1, cacheWrite: 1.25, output: 5 } } as const;
const verdictOf = (publicationNumber: string, verdict: string) => ({
  publicationNumber, verdict, score: verdict === 'reject' ? 0 : 70, confidence: 0.8, reason: 'פיתוח מערכת, לשאלות:\ndana@example.gov.il\n050-1234567',
});

let db: Database.Database;
let store: Store;
let log: string;
let isDown: boolean;
let requests: { url: string; init: RequestInit; spans: Span[] }[];
beforeEach(() => {
  db = openDatabase(':memory:');
  store = new Store(db);
  store.runs.lockRuns = () => () => {};
  store.runs.isRunWorking = () => false;
  store.tenders.saveList([tender('1'), tender('2'), tender('3')], true, NOW);
  store.tenders.savePage(details('1'), NOW);
  store.feedback.addPersonOpinion({ publicationNumber: '3', profileId: 'p1', relevant: false, note: 'SECRET note' }, NOW);
  log = '';
  isDown = false;
  requests = [];
});
afterEach(() => db.close());

const logger = createLogger({ write: (line) => void (log += line) });

/** Tender 1 is unclear and then fits, and 2 is rejected. */
const answers: AskModel = (question) => {
  const value = question.tier === 'cheap'
    ? { judgments: [verdictOf('1', 'unclear'), verdictOf('2', 'reject')] }
    : verdictOf('1', 'match');
  return Promise.resolve({ value: question.schema.parse(value), ...payment(choice, { input: 1_000, cachedInput: 0, cacheWrite: 0, output: 200 }) });
};

const agent = (ask = answers, checkpointer = new MemorySaver()) => new TendersAgent({
  store, checkpointer, now: () => NOW, limits: { maxCostUsd: 0.5 }, log: logger, models: createAgentModels(ask),
});

function send(status = 202, now = NOW) {
  return sendTraces({
    store, settings, now: () => now, log: logger,
    fetch: (url, init = {}) => {
      if (isDown) return Promise.reject(new TypeError('fetch failed'));
      requests.push({ url: url as string, init, spans: (JSON.parse(init.body as string) as { post: Span[] }).post });
      return Promise.resolve(new Response('{}', { status }));
    },
  });
}

describe('a trace in LangSmith', () => {
  it('shows the run as a tree, in order, with every model call in full', async () => {
    await agent().start(profile, 'r1');
    expect(await send()).toEqual({ sent: 1, failed: false });
    const [{ url, init, spans } = { url: '', init: {}, spans: [] }] = requests;
    expect(url).toBe('https://eu.api.smith.langchain.com/runs/batch');
    expect(init.headers).toMatchObject({ 'x-api-key': 'test-key' });

    const [root, ...rest] = spans;
    expect(root).toMatchObject({ name: 'tenders run', run_type: 'chain', session_name: 'tests', outputs: { status: 'completed', metrics: { matched: 1 } } });
    expect(root?.parent_run_id).toBeUndefined();
    const under = (parent: Span | undefined) => rest.filter((s) => s.parent_run_id === parent?.id).map((s) => s.name);
    expect(under(root)).toEqual(['filter', 'next: evaluate', 'evaluate', 'next: investigate', 'investigate', 'next: compose_report', 'compose_report', 'persist']);
    const step = rest.find((s) => s.name === 'evaluate' && s.run_type === 'chain');
    expect(under(step)).toEqual(['open_tenders', 'check_tenders', 'evaluate']);

    const byId = new Map(spans.map((s) => [s.id, s]));
    expect(byId.size).toBe(spans.length);
    for (const s of spans) {
      const parent = byId.get(s.parent_run_id ?? '');
      expect(s.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(s.trace_id).toBe(root?.id);
      expect(s.dotted_order).toMatch(new RegExp(`^${parent ? `${parent.dotted_order}\\.` : ''}\\d{8}T\\d{12}Z${s.id}$`));
      expect(s.end_time >= s.start_time).toBe(true);
      expect(s.extra.metadata).toMatchObject({ thread_id: 'r1', profile: 'p1', profile_version: profileVersion(profile) });
    }
    expect(spans.map((s) => s.dotted_order)).toEqual(spans.map((s) => s.dotted_order).sort());

    const call = rest.find((s) => s.name === 'investigate' && s.run_type === 'llm');
    const [system, user] = call?.inputs['messages'] as { content: string }[];
    expect(system?.content).toContain('You take a closer look');
    expect(JSON.parse(user?.content ?? '')).toMatchObject({ tender: { publicationNumber: '1', title: 'פיתוח מערכת 1' } });
    expect(JSON.stringify(call?.outputs)).toContain('match');
    const usage = call?.extra.metadata['usage_metadata'] as Record<string, number>;
    expect(usage).toMatchObject({ input_tokens: 1_000, output_tokens: 200, total_tokens: 1_200 });
    expect(usage['input_cost']).toBeCloseTo(0.001);
    expect(usage['output_cost']).toBeCloseTo(0.001);
    expect(usage['total_cost']).toBeCloseTo(0.002);
  });

  it('never holds the text of the profile, an opinion of the person or contact details', async () => {
    await agent().start(profile, 'r1');
    await send();
    const body = requests[0]?.init.body as string;
    expect(body).not.toContain('SECRET');
    expect(body).not.toContain('dana@');
    expect(body).not.toContain('1234567');
    const call = requests[0]?.spans.find((s) => s.name === 'investigate' && s.run_type === 'llm');
    const [answer] = call?.outputs['messages'] as { content: string }[];
    expect(JSON.parse(answer?.content ?? '')).toMatchObject({ judgments: [{ reason: 'פיתוח מערכת, לשאלות:\n[mail]\n[phone]' }] });
  });

  it('names the workspace only when one is set, and says what a refused key may need', async () => {
    await agent().start(profile, 'r1');
    await send(403);
    expect(requests[0]?.init.headers).not.toHaveProperty('x-tenant-id');
    expect(log).toContain('LANGSMITH_WORKSPACE_ID');
    expect(langSmithFromEnvironment({ LANGSMITH_API_KEY: 'k', LANGSMITH_WORKSPACE_ID: 'w' })?.workspaceId).toBe('w');
    await sendTraces({
      store, settings: { ...settings, workspaceId: 'w' }, now: () => NOW, log: logger,
      fetch: (_, init) => {
        expect(init?.headers).toMatchObject({ 'x-tenant-id': 'w' });
        return Promise.resolve(new Response('{}'));
      },
    });
    expect(store.runs.runsToTrace(new Date(0))).toEqual([]);
  });

  it('is sent once', async () => {
    await agent().start(profile, 'r1');
    await send();
    expect(await send()).toEqual({ sent: 0, failed: false });
    expect(requests).toHaveLength(1);
  });

  it('is sent later when LangSmith could not be reached, and the run is not touched', async () => {
    await agent().start(profile, 'r1');
    isDown = true;
    expect(await send()).toEqual({ sent: 0, failed: true });
    expect(log).toContain('could not send a trace to LangSmith');
    expect(log).not.toContain('test-key');
    expect(store.runs.getRun('r1')?.status).toBe('completed');
    isDown = false;
    expect(await send()).toEqual({ sent: 1, failed: false });
  });

  it.each([401, 429, 500])('stays to be sent after status %i', async (status) => {
    await agent().start(profile, 'r1');
    expect(await send(status)).toEqual({ sent: 0, failed: true });
    expect(await send()).toEqual({ sent: 1, failed: false });
    // The same ids, so that LangSmith can tell that it is the same trace.
    expect(requests[1]?.spans.map((s) => s.id)).toEqual(requests[0]?.spans.map((s) => s.id));
  });

  it('counts as sent when LangSmith already has it', async () => {
    await agent().start(profile, 'r1');
    expect(await send(409)).toEqual({ sent: 1, failed: false });
  });

  it('does not hold up the others when LangSmith refuses it', async () => {
    await agent().start(profile, 'r1');
    store.tenders.saveList([tender('4')], false, NOW);
    await agent().start(profile, 'r2');
    expect(await send(422)).toEqual({ sent: 0, failed: true });
    expect(requests.map((r) => r.spans[0]?.extra.metadata['thread_id'])).toEqual(['r1', 'r2']);
  });

  it('has new ids when the run went on since the last try', async () => {
    const checkpointer = new MemorySaver();
    await expect(agent(() => Promise.reject(new Error('down')), checkpointer).start(profile, 'r1')).rejects.toThrow();
    await send(500);
    await agent(answers, checkpointer).resume('r1');
    await send();
    const [before = [], after = []] = requests.map((r) => r.spans.map((s) => s.id));
    expect(after.length).toBeGreaterThan(before.length);
    expect(after.filter((id) => before.includes(id))).toEqual([]);
  });

  it('waits while the last events of a completed run are being saved', async () => {
    await agent().start(profile, 'r1');
    store.runs.startEvent('r1', { stepId: null, kind: 'step', name: 'persist' }, NOW);
    store.runs.isRunWorking = () => true;
    expect(await send()).toEqual({ sent: 0, failed: false });
  });

  it('is not sent when the run is older than a week', async () => {
    await agent().start(profile, 'r1');
    expect(await send(202, new Date(NOW.getTime() + 8 * 24 * 60 * 60 * 1000))).toEqual({ sent: 0, failed: false });
  });

  it('shows a failed run, and then only what the resumed run added, in the same thread', async () => {
    const checkpointer = new MemorySaver();
    await expect(agent(() => Promise.reject(new Error('refused lsv2_pt_abc123')), checkpointer).start(profile, 'r1')).rejects.toThrow();
    await send();
    await agent(answers, checkpointer).resume('r1');
    await send();
    const [failed, resumed] = requests.map((r) => r.spans);
    expect(failed?.[0]).toMatchObject({ error: 'Error: refused [key]', outputs: { status: 'failed' }, extra: { metadata: { thread_id: 'r1', resumed: false } } });
    expect(failed?.find((s) => s.run_type === 'llm')).toMatchObject({ error: 'Error: refused [key]', inputs: { asked: ['2', '1'] } });
    expect(resumed?.[0]).toMatchObject({ outputs: { status: 'completed' }, extra: { metadata: { thread_id: 'r1', resumed: true } } });
    expect(resumed?.[1]?.name).toBe('evaluate');
    expect(resumed?.[0]?.id).not.toBe(failed?.[0]?.id);
  });

  it('shows a run whose process was killed, but not one that is still working', async () => {
    store.runs.startRun('r1', 'p1', NOW);
    store.runs.startEvent('r1', { stepId: null, kind: 'step', name: 'filter' }, NOW);
    store.runs.isRunWorking = () => true;
    expect(await send()).toEqual({ sent: 0, failed: false });
    store.runs.isRunWorking = () => false;
    await send();
    expect(requests[0]?.spans.map((s) => s.error)).toEqual(['The process was stopped', 'It did not end']);
  });
});

describe('the settings of LangSmith', () => {
  it('are off without a key', () => {
    expect(langSmithFromEnvironment({ LANGSMITH_ENDPOINT: 'https://api.smith.langchain.com' })).toBeNull();
    expect(langSmithFromEnvironment({ LANGSMITH_API_KEY: '' })).toBeNull();
  });

  it('have defaults, and accept only an address of LangSmith', () => {
    expect(langSmithFromEnvironment({ LANGSMITH_API_KEY: 'k' })).toEqual({ apiKey: 'k', endpoint: 'https://api.smith.langchain.com', project: 'tenders-agent' });
    for (const endpoint of ['http://api.smith.langchain.com', 'https://api.smith.langchain.com.example.com', 'https://example.com']) {
      expect(() => langSmithFromEnvironment({ LANGSMITH_API_KEY: 'k', LANGSMITH_ENDPOINT: endpoint })).toThrow('LANGSMITH_ENDPOINT');
    }
  });
});
