// Compares what the agent's first look (`evaluate`) says about tenders with what a person said.
import { z } from 'zod';
import type { AgentModels } from '../models/agent-models.ts';
import { isRefused } from '../models/ask.ts';
import type { Profile } from '../profile.ts';
import { filterTenders } from '../tender/filter.ts';
import { JudgmentSchema, type Judgment } from '../tender/judgment.ts';
import type { Tender } from '../tender/tender.ts';

const SampleTender = z.strictObject({
  publicationNumber: z.string().regex(/^\d+$/),
  title: z.string().min(1),
  publisher: z.string(),
  url: z.url({ protocol: /^https$/, hostname: /^mr\.gov\.il$/ }),
});
export const SampleSchema = z
  .array(SampleTender)
  .min(1)
  .refine((all) => new Set(all.map((t) => t.publicationNumber)).size === all.length, 'A tender appears twice');
export type SampleTender = z.output<typeof SampleTender>;

/** `unsure`: the person could not tell. Such a tender is not counted as right or wrong. */
export const LabelsSchema = z.record(z.string(), z.enum(['relevant', 'not_relevant', 'unsure']));
export type Labels = z.output<typeof LabelsSchema>;

/** `excluded`: code removed it before the model. `no_answer`: the model gave none that can be used. */
export type Verdict = Judgment['verdict'] | 'excluded' | 'no_answer';
export interface Outcome {
  verdict: Verdict;
  score: number;
  reason: string;
}
/** What one pass over the sample said, by publication number. */
export type Pass = Record<string, Outcome>;

export class OverBudgetError extends Error {
  override name = 'OverBudgetError';
}

/** Throws before a request that could take the total over the budget. For `modelFromEnvironment`. */
export function hardLimit(maxCostUsd: number, spent: () => number): (highestCostUsd: number) => void {
  return (highest) => {
    if (spent() + highest > maxCostUsd) {
      throw new OverBudgetError(`The next request could take the total over $${maxCostUsd}`);
    }
  };
}

/** Closed tenders are fine for judging the work, so status and deadline are set to pass the filter. */
function asOpen(tender: SampleTender, now: Date): Tender {
  return {
    ...tender,
    type: null,
    status: 'open',
    statusText: '',
    procedureNumber: null,
    publishedOn: null,
    updatedOn: null,
    deadline: new Date(now.getTime() + 24 * 60 * 60_000).toISOString(),
  };
}

export interface JudgeOptions {
  models: Pick<AgentModels, 'evaluate'>;
  profile: Profile;
  sample: readonly SampleTender[];
  /** The same tender can get another verdict the next time, so each one is judged several times. */
  passes: number;
  /** Tenders in one request, as in a real run. */
  batch: number;
  onCost: (usd: number) => void;
}

/**
 * Judges the sample as a run would. When the budget or an error ends it early, `stopped` says why,
 * and the complete passes are still returned, because they were paid for.
 */
export async function judgeSample({ models, profile, sample, passes, batch, onCost }: JudgeOptions): Promise<{ passes: Pass[]; stopped: Error | null }> {
  const now = new Date();
  const { kept } = filterTenders(sample.map((t) => asOpen(t, now)), { now, exclusions: profile.exclusions, decided: new Set() });
  const done: Pass[] = [];
  for (let n = 0; n < passes; n++) {
    const pass: Pass = Object.fromEntries(
      sample.map((t) => [t.publicationNumber, { verdict: 'excluded', score: 0, reason: '' }]),
    );
    const queue: Tender[][] = [];
    for (let i = 0; i < kept.length; i += batch) queue.push(kept.slice(i, i + batch));
    let refusedInARow = 0;
    for (let asked = queue.shift(); asked; asked = queue.shift()) {
      let answer;
      try {
        answer = await models.evaluate(profile, asked);
      } catch (error) {
        // As in a real run: a refused batch is asked one by one, and only the refused tender is left
        // out. A whole batch refused in a row is not about a title, but about a wrong setting.
        if (isRefused(error)) {
          if (asked.length > 1) {
            queue.unshift(...asked.map((t) => [t]));
            continue;
          }
          refusedInARow += 1;
          if (refusedInARow < batch) {
            for (const t of asked) pass[t.publicationNumber] = { verdict: 'no_answer', score: 0, reason: String(error) };
            continue;
          }
        }
        return { passes: done, stopped: error instanceof Error ? error : new Error(String(error)) };
      }
      refusedInARow = 0;
      onCost(answer.costUsd);
      for (const t of asked) pass[t.publicationNumber] = { verdict: 'no_answer', score: 0, reason: answer.problem ?? '' };
      for (const judgment of answer.value) {
        const { success, data } = JudgmentSchema.safeParse(judgment);
        if (success && asked.some((t) => t.publicationNumber === data.publicationNumber)) {
          pass[data.publicationNumber] = { verdict: data.verdict, score: data.score, reason: data.reason };
        }
      }
    }
    done.push(pass);
  }
  return { passes: done, stopped: null };
}

export interface PassScore {
  /** Tenders the agent would show at once. */
  alerts: number;
  relevantAlerts: number;
  /** Tenders the person called relevant. */
  relevant: number;
  /** Relevant tenders that would be lost: rejected, or excluded by code. */
  missed: number;
  /** Tenders left for the closer look, which is not measured here. */
  unclear: number;
  noAnswer: number;
  /** The 10 alerts with the highest score, or all of them when there are fewer. */
  top: { shown: number; relevant: number };
}

export function scorePass(pass: Pass, labels: Labels): PassScore {
  const judged = Object.entries(pass).flatMap(([number, outcome]) => {
    const label = labels[number];
    return label === undefined || label === 'unsure' ? [] : [{ number, ...outcome, relevant: label === 'relevant' }];
  });
  const alerts = judged
    .filter((j) => j.verdict === 'match')
    .sort((a, b) => b.score - a.score || a.number.localeCompare(b.number));
  const relevant = judged.filter((j) => j.relevant);
  const count = (verdict: Verdict) => judged.filter((j) => j.verdict === verdict).length;
  const top = alerts.slice(0, 10);
  return {
    alerts: alerts.length,
    relevantAlerts: alerts.filter((j) => j.relevant).length,
    relevant: relevant.length,
    missed: relevant.filter((j) => j.verdict === 'reject' || j.verdict === 'excluded').length,
    unclear: count('unclear'),
    noAnswer: count('no_answer'),
    top: { shown: top.length, relevant: top.filter((j) => j.relevant).length },
  };
}

const percent = (part: number, whole: number) => (whole === 0 ? 'none' : `${Math.round((100 * part) / whole)}%`);

/** The result as Markdown. Every number is computed from the labels and the verdicts. */
export function renderAccuracy(sample: readonly SampleTender[], labels: Labels, passes: readonly Pass[]): string {
  const given = sample.map((t) => labels[t.publicationNumber]);
  const count = (label: Labels[string] | undefined) => given.filter((g) => g === label).length;
  const rows = passes.map((pass, i) => {
    const s = scorePass(pass, labels);
    return `| ${i + 1} | ${s.relevantAlerts} of ${s.alerts} (${percent(s.relevantAlerts, s.alerts)}) | ${s.top.relevant} of ${s.top.shown} | ${s.missed} of ${s.relevant} (${percent(s.missed, s.relevant)}) | ${s.unclear} | ${s.noAnswer} |`;
  });
  const details = sample.map((t) => ({ ...t, label: labels[t.publicationNumber], outcomes: passes.flatMap((p) => p[t.publicationNumber] ?? []) }));
  const line = (d: (typeof details)[number]) =>
    `- [${d.title.replace(/[[\]\\]/g, '\\$&')}](${d.url}): person ${d.label ?? 'no label'}, agent ${d.outcomes.map((o) => `${o.verdict} ${o.score}`).join(', ')}`;
  const section = (title: string, chosen: typeof details) =>
    chosen.length === 0 ? [] : ['', `## ${title} (${chosen.length})`, '', ...chosen.map(line)];
  return [
    `Labels: ${count('relevant')} relevant, ${count('not_relevant')} not relevant, ${count('unsure')} unsure, ${count(undefined)} missing. Only the first two count.`,
    '',
    '| Pass | Alerts that are relevant | Of the 10 highest scores | Relevant ones missed | Left for the closer look | No answer |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows,
    ...section('Wrong alerts', details.filter((d) => d.label === 'not_relevant' && d.outcomes.some((o) => o.verdict === 'match'))),
    ...section('Missed', details.filter((d) => d.label === 'relevant' && d.outcomes.some((o) => o.verdict === 'reject' || o.verdict === 'excluded'))),
    ...section('Verdict changed between passes', details.filter((d) => new Set(d.outcomes.map((o) => o.verdict)).size > 1)),
  ].join('\n');
}
