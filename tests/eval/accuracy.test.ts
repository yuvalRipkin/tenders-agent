import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { hardLimit, judgeSample, OverBudgetError, renderAccuracy, SampleSchema, scorePass, type Labels, type Outcome, type SampleTender, type Verdict } from '../../src/eval/accuracy.ts';
import type { AgentModels } from '../../src/models/agent-models.ts';
import type { Profile } from '../../src/profile.ts';
import type { Judgment } from '../../src/tender/judgment.ts';

const profile: Profile = { id: 'p', goal: 'תוכנה', description: 'חברת תוכנה', exclusions: ['מחשבים ניידים'] };
const item = (publicationNumber: string, title = `פיתוח ${publicationNumber}`): SampleTender => ({
  publicationNumber, title, publisher: 'משרד', url: `https://mr.gov.il/ilgstorefront/he/p/${publicationNumber}`,
});
const judge = (publicationNumber: string, verdict: Judgment['verdict'], score = 50): Judgment => ({
  publicationNumber, verdict, score, confidence: 1, reason: 'סיבה',
});
const said = (verdict: Verdict, score = 0): Outcome => ({ verdict, score, reason: '' });

function run(evaluate: AgentModels['evaluate'], sample: SampleTender[], passes = 1) {
  let cost = 0;
  const done = judgeSample({ models: { evaluate }, profile, sample, passes, batch: 2, onCost: (usd) => { cost += usd; } });
  return done.then(({ passes: result, stopped }) => ({ result, stopped, cost }));
}

describe('judgeSample', () => {
  it('asks in batches, as a run does, and never about a tender that code excludes', async () => {
    const asked: string[][] = [];
    const { result, cost } = await run((_, tenders) => {
      asked.push(tenders.map((t) => t.publicationNumber));
      return Promise.resolve({ value: tenders.map((t) => judge(t.publicationNumber, 'match')), costUsd: 0.01 });
    }, [item('1'), item('2', 'מחשבים ניידים'), item('3'), item('4')], 2);
    expect(asked).toEqual([['1', '3'], ['4'], ['1', '3'], ['4']]);
    expect(result.map((p) => p['2']?.verdict)).toEqual(['excluded', 'excluded']);
    expect(cost).toBeCloseTo(0.04);
  });

  it('counts an answer that is missing, invalid or about another tender as no answer', async () => {
    const { result } = await run(
      () => Promise.resolve({ value: [judge('1', 'match', 900), judge('9', 'match')], costUsd: 0 }),
      [item('1'), item('2')],
    );
    expect(result).toEqual([{ 1: said('no_answer'), 2: said('no_answer') }]);
  });

  it('leaves out only the tender that the provider refuses, and stops when it refuses them all', async () => {
    const refusal = Object.assign(new Error('refused'), { status: 400 });
    const refuse = (bad: string[]): AgentModels['evaluate'] => (_, tenders) =>
      tenders.some((t) => bad.includes(t.publicationNumber))
        ? Promise.reject(refusal)
        : Promise.resolve({ value: tenders.map((t) => judge(t.publicationNumber, 'match')), costUsd: 0 });
    const sample = [item('1'), item('2'), item('3')];
    const { result, stopped } = await run(refuse(['1']), sample);
    expect(stopped).toBeNull();
    expect(Object.values(result[0] ?? {}).map((o) => o.verdict)).toEqual(['no_answer', 'match', 'match']);
    expect(await run(refuse(['1', '2', '3']), sample)).toMatchObject({ result: [], stopped: refusal });
  });

  it.each([new OverBudgetError('x'), new Error('timeout')])('keeps the complete passes when it ends early: %s', async (error) => {
    let calls = 0;
    const evaluate: AgentModels['evaluate'] = (_, tenders) =>
      ++calls > 3 ? Promise.reject(error) : Promise.resolve({ value: tenders.map((t) => judge(t.publicationNumber, 'reject')), costUsd: 0 });
    const { result, stopped } = await run(evaluate, [item('1'), item('2'), item('3')], 3);
    expect(result).toHaveLength(1);
    expect(stopped).toBe(error);
  });
});

it('hardLimit refuses a request that could pass the budget, before it is sent', () => {
  let spent = 0;
  const before = hardLimit(0.05, () => spent);
  expect(() => before(0.05)).not.toThrow();
  spent = 0.02;
  expect(() => before(0.04)).toThrow(OverBudgetError);
});

describe('the score', () => {
  const labels: Labels = { 1: 'relevant', 2: 'not_relevant', 3: 'relevant', 4: 'relevant', 5: 'unsure', 6: 'relevant', 7: 'not_relevant' };
  const pass = {
    1: said('match', 90), 2: said('match', 80), 3: said('reject'), 4: said('excluded'), 5: said('match', 99),
    6: said('unclear'), 7: said('no_answer'), 8: said('match', 95),
  };

  it('counts only tenders that a person decided on', () => {
    expect(scorePass(pass, labels)).toEqual({
      alerts: 2, relevantAlerts: 1, relevant: 4, missed: 2, unclear: 1, noAnswer: 1, top: { shown: 2, relevant: 1 },
    });
  });

  it('takes the 10 alerts with the highest score', () => {
    const numbers = Array.from({ length: 12 }, (_, i) => String(i + 1));
    const all = Object.fromEntries(numbers.map((n) => [n, said('match', Number(n))]));
    const marks: Labels = Object.fromEntries(numbers.map((n) => [n, Number(n) <= 3 ? 'not_relevant' : 'relevant']));
    expect(scorePass(all, marks).top).toEqual({ shown: 10, relevant: 9 });
  });

  it('names each mistake and each verdict that changed, with its official link', () => {
    const text = renderAccuracy([item('1'), item('2'), item('3')], labels, [
      { 1: said('match', 90), 2: said('match', 80), 3: said('match', 70) },
      { 1: said('match', 90), 2: said('match', 80), 3: said('reject', 10) },
    ]);
    expect(text).toContain('| 1 | 2 of 3 (67%) | 2 of 3 | 0 of 2 (0%) | 0 | 0 |');
    expect(text).toContain('| 2 | 1 of 2 (50%) | 1 of 2 | 1 of 2 (50%) | 0 | 0 |');
    expect(text).toContain('## Wrong alerts (1)');
    expect(text).toContain('## Verdict changed between passes (1)');
    expect(text).toContain('(https://mr.gov.il/ilgstorefront/he/p/3): person relevant, agent match 70, reject 10');
  });
});

it('the saved sample is valid, and each link leads to its own tender', () => {
  const sample = SampleSchema.parse(JSON.parse(readFileSync('evals/software/sample.json', 'utf8')));
  expect(sample).toHaveLength(40);
  for (const t of sample) expect(t.url.endsWith(`/p/${t.publicationNumber}`)).toBe(true);
});
