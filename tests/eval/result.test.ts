// The first test fails when a change makes the accuracy result in git out of date. It is free: it
// compares what would be asked, and asks nothing.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { LabelsSchema, SampleSchema } from '../../src/eval/accuracy.ts';
import { measuredSetup, ResultSchema, toResult, type Setup } from '../../src/eval/result.ts';
import { DEFAULT_LIMITS } from '../../src/graph/graph.ts';
import { loadProfile } from '../../src/profile.ts';

const read = <T>(file: string, schema: z.ZodType<T>) => schema.parse(JSON.parse(readFileSync(file, 'utf8')));

describe.each(readdirSync('evals'))('the accuracy result of %s', (name) => {
  it('was measured with the prompt, model, profile and labels in the repository', async () => {
    const setup = await measuredSetup({
      profile: loadProfile(`profiles/${name}.json`),
      sample: read(`evals/${name}/sample.json`, SampleSchema),
      labels: read(`evals/${name}/labels.json`, LabelsSchema),
      batch: DEFAULT_LIMITS.evaluateBatch,
    });
    const { model, fingerprint } = read(`evals/${name}/result.json`, ResultSchema);
    expect(
      { model, fingerprint },
      `The first look at a tender changed, so evals/${name}/result.json is out of date. Measure it again (paid, needs approval): pnpm paid:evaluate --profile profiles/${name}.json --sample evals/${name}`,
    ).toEqual(setup);
  });
});

describe('measuredSetup', () => {
  const tender = (n: string) => ({ publicationNumber: n, title: `פיתוח ${n}`, publisher: 'משרד', url: `https://mr.gov.il/ilgstorefront/he/p/${n}` });
  const base: Setup = {
    profile: { id: 'p', goal: 'תוכנה', description: 'חברת תוכנה', exclusions: ['מחשבים ניידים'] },
    sample: [tender('1'), tender('2'), tender('3')],
    labels: { 1: 'relevant', 2: 'not_relevant' },
    batch: 2,
  };
  const of = async (change: Partial<Setup>) => (await measuredSetup({ ...base, ...change })).fingerprint;

  it('stays the same when nothing that is measured changes', async () => {
    const same = await of({});
    expect(await of({})).toBe(same);
    expect(await of({ labels: { 2: 'not_relevant', 1: 'relevant' } })).toBe(same);
    // Neither reaches the model: the name of the profile, and an exclusion that no title contains.
    expect(await of({ profile: { ...base.profile, id: 'q', exclusions: ['ריהוט'] } })).toBe(same);
  });

  it.each<[string, Partial<Setup>]>([
    ['the description', { profile: { ...base.profile, description: 'חברת סייבר' } }],
    ['an exclusion that removes a tender', { profile: { ...base.profile, exclusions: ['פיתוח 3'] } }],
    ['the model', { provider: 'anthropic' }],
    ['a label', { labels: { ...base.labels, 2: 'relevant' } }],
    ['the sample', { sample: base.sample.slice(1) }],
    ['the number of tenders in a request', { batch: 3 }],
  ])('changes with %s', async (_, change) => {
    expect(await of(change)).not.toBe(await of({}));
  });

  it('names the model, and fails when nothing would be asked', async () => {
    expect((await measuredSetup({ ...base, provider: 'anthropic' })).model).toMatch(/^claude-/);
    await expect(of({ profile: { ...base.profile, exclusions: ['פיתוח'] } })).rejects.toThrow('nothing to measure');
  });
});

describe('toResult', () => {
  it('refuses fewer than 3 passes', () => {
    const pass = { 1: { verdict: 'match' as const, score: 90, reason: '' } };
    const make = (n: number) => () => toResult('2026-12-25T00:00:00.000Z', { model: 'm', fingerprint: '0'.repeat(16) }, Array.from({ length: n }, () => pass), { 1: 'relevant' });
    expect(make(2)).toThrow();
    expect(make(3)().passes[0]).toMatchObject({ alerts: 1, relevantAlerts: 1, missed: 0 });
  });
});
