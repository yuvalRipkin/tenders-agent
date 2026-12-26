import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { agreement, judgeReason, MIN_JUDGMENTS, ReasonsSchema } from '../../src/eval/judge.ts';
import type { AskModel } from '../../src/models/ask.ts';

const same: { person: boolean; judge: boolean | null }[] = Array.from({ length: MIN_JUDGMENTS }, () => ({ person: true, judge: true }));

describe('agreement', () => {
  it('trusts the judge only with enough judgments of a person', () => {
    expect(agreement(same).trusted).toBe(true);
    expect(agreement(same.slice(1)).trusted).toBe(false);
  });

  it('does not trust a judge that agrees with under nine in ten', () => {
    const four = Array.from({ length: 4 }, () => ({ person: true, judge: false }));
    expect(agreement([...same.slice(4), ...four])).toEqual({ compared: MIN_JUDGMENTS, agreed: MIN_JUDGMENTS - 4, trusted: false });
  });

  it('leaves out a reason that the judge did not answer', () => {
    expect(agreement([...same, { person: false, judge: null }])).toEqual({ compared: MIN_JUDGMENTS, agreed: MIN_JUDGMENTS, trusted: true });
  });
});

describe('judgeReason', () => {
  const reason = { shown: { title: 'כותרת', publisher: 'משרד', type: null }, verdict: 'reject' as const, reason: 'סיבה' };

  it('shows the model the reason as data and never in the instructions', async () => {
    const asked: { instructions: string; input: string }[] = [];
    const ask = ((question: { instructions: string; input: string }) => {
      asked.push(question);
      return Promise.resolve({ value: { why: 'כתוב בכותרת', isTrue: true }, costUsd: 0.001 });
    }) as AskModel;
    expect(await judgeReason(ask, reason)).toEqual({ isTrue: true, why: 'כתוב בכותרת', costUsd: 0.001 });
    expect(asked[0]?.input).toContain('סיבה');
    expect(asked[0]?.instructions).not.toContain('סיבה');
  });

  it('gives no judgment when the model gave no usable answer', async () => {
    const ask = (() => Promise.resolve({ value: null, costUsd: 0.002, problem: 'no answer' })) as AskModel;
    expect(await judgeReason(ask, reason)).toEqual({ isTrue: null, why: 'no answer', costUsd: 0.002 });
  });
});

describe('the reasons to compare the judge on', () => {
  it('are enough to reach the least number of judgments with a few more, and each has its own id', () => {
    const reasons = ReasonsSchema.parse(JSON.parse(readFileSync('eval-cases/judge/reasons.json', 'utf8')));
    expect(new Set(reasons.map(({ id }) => id)).size).toBe(reasons.length);
    expect(reasons.length).toBeGreaterThanOrEqual(26);
  });
});
