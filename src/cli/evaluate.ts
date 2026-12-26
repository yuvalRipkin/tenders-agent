// Judges the labelled sample and compares it with what a person said. PAID: it calls the cheap
// model, and never passes --max-cost. It does not contact mr.gov.il, so it works at any hour.
//
//   pnpm paid:evaluate --profile profiles/software.json --sample evals/software
//   --passes 3         how many times each tender is judged
//   --max-cost 0.05    the most that all passes together may cost
//
// It saves the numbers as result.json next to the sample, for the pull request. A test fails when a
// change makes them out of date (see Accuracy evaluation in DESIGN.md).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import type { z } from 'zod';
import { hardLimit, judgeSample, LabelsSchema, OverBudgetError, renderAccuracy, SampleSchema } from '../eval/accuracy.ts';
import { measuredSetup, MIN_PASSES, toResult } from '../eval/result.ts';
import { DEFAULT_LIMITS } from '../graph/graph.ts';
import { createAgentModels } from '../models/agent-models.ts';
import { modelFromEnvironment } from '../models/provider.ts';
import { loadProfile } from '../profile.ts';

const { values } = parseArgs({
  options: {
    profile: { type: 'string', default: 'profiles/software.json' },
    sample: { type: 'string', default: 'evals/software' },
    passes: { type: 'string', default: '3' },
    'max-cost': { type: 'string', default: '0.05' },
  },
});
const passes = Number(values.passes);
const maxCostUsd = Number(values['max-cost']);
if (!Number.isInteger(passes) || passes < 1) throw new Error('--passes must be a whole number above 0');
if (!(maxCostUsd > 0 && maxCostUsd < Infinity)) throw new Error('--max-cost must be a number of dollars above 0');

// Everything that can stop the evaluation is checked before the first paid call.
const read = <T>(file: string, schema: z.ZodType<T>) =>
  schema.parse(JSON.parse(readFileSync(path.join(values.sample, file), 'utf8')));
const profile = loadProfile(values.profile);
const sample = read('sample.json', SampleSchema);
const labels = read('labels.json', LabelsSchema);
const known = new Set(sample.map((t) => t.publicationNumber));
const strangers = Object.keys(labels).filter((number) => !known.has(number));
if (strangers.length > 0) throw new Error(`Labels of tenders that are not in the sample: ${strangers.join(', ')}`);
if (!Object.values(labels).some((label) => label !== 'unsure')) throw new Error('No tender is labelled yet. Nothing was paid.');
const batch = DEFAULT_LIMITS.evaluateBatch;
const setup = await measuredSetup({ profile, sample, labels, batch, provider: process.env['MODEL_PROVIDER'] });
// Only what the repository ships is kept in git, and not a try with another profile or provider.
const isShipped = path.resolve(values.profile) === path.resolve('profiles', `${path.basename(values.sample)}.json`)
  && setup.fingerprint === (await measuredSetup({ profile, sample, labels, batch })).fingerprint;

let spent = 0;
const models = createAgentModels(modelFromEnvironment(process.env, undefined, undefined, hardLimit(maxCostUsd, () => spent)));
const startedAt = new Date().toISOString();
try {
  const { passes: done, stopped } = await judgeSample({
    models, profile, sample, passes, batch, onCost: (usd) => { spent += usd; },
  });
  if (stopped) {
    process.exitCode = 1;
    // Only our own check is sure to cost nothing. A request that failed otherwise may be billed.
    const billed = stopped instanceof OverBudgetError ? '' : '. The failed request may be billed, and is not in the cost below';
    console.error(`Stopped after ${done.length} of ${passes} passes: ${stopped.message}${billed}`);
    if (done.length === 0) throw new Error('No pass was completed', { cause: stopped });
  }
  mkdirSync('data/evals', { recursive: true });
  const file = `data/evals/${startedAt.replace(/[:.]/g, '-')}.json`;
  writeFileSync(file, JSON.stringify({ startedAt, profile, costUsd: spent, labels, passes: done }, null, 2));
  console.log(renderAccuracy(sample, labels, done));
  console.error(`Every verdict and reason: ${file}`);
  if (done.length < MIN_PASSES || !isShipped) {
    console.error(`result.json was not changed: it needs ${MIN_PASSES} complete passes with the profile of the sample and the default provider`);
  } else {
    const kept = path.join(values.sample, 'result.json');
    writeFileSync(kept, `${JSON.stringify(toResult(startedAt, setup, done, labels), null, 2)}\n`);
    console.error(`Commit ${kept}`);
  }
} finally {
  console.error(`Cost: $${spent.toFixed(4)}`);
}
