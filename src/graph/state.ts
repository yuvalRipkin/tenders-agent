import { ReducedValue, StateSchema } from '@langchain/langgraph';
import { z } from 'zod';
import { ProfileSchema } from '../profile.ts';
import type { ReportedChange, RunMetrics } from '../store/runs.ts';
import { DecisionSchema, type Decision } from '../tender/judgment.ts';
import type { Tender } from '../tender/tender.ts';

export const LimitsSchema = z.object({
  /** After this many steps the run stops looking and reports what it has. */
  maxSteps: z.number(),
  /** Checked between steps, so the last paid step can go over it. */
  maxCostUsd: z.number(),
  /** Tenders per `evaluate` step. Each step is saved, so a crash loses at most one batch. */
  evaluateBatch: z.number(),
});
export type Limits = z.output<typeof LimitsSchema>;

const total = () =>
  new ReducedValue(z.number().default(0), { reducer: (sum: number, more: number) => sum + more });
const list = () =>
  new ReducedValue(
    z.array(z.string()).default(() => []),
    { reducer: (all: string[], more: string[]) => [...all, ...more] },
  );

/**
 * Everything a run knows. It is saved after every step, so it must stay plain JSON data.
 * Fields without a reducer are replaced by the node that returns them.
 */
export const AgentState = new StateSchema({
  runId: z.string(),
  profile: ProfileSchema,
  /** Saved with the run, so that a resumed run keeps the budget it was started with. */
  limits: LimitsSchema,

  /** How many tenders the database holds as open. */
  fetched: z.number().default(0),
  /** Publication numbers of the open tenders that a model may see. Only numbers, because every step saves them. */
  candidates: z.array(z.string()).default(() => []),
  removed: z.custom<RunMetrics['removed']>().default(() => ({})),

  /** Publication numbers a model was asked about, also when it gave no usable answer. */
  evaluated: list(),
  investigated: list(),
  /** The tenders of a batch that the provider refused. Each is asked about alone, to find the one it refuses. */
  alone: list(),
  /** Tenders that the provider refused to be asked about. They are in `evaluated` too. */
  refused: list(),
  /** The latest decision for each publication number. */
  decisions: new ReducedValue(
    z.record(z.string(), DecisionSchema).default(() => ({})),
    {
      reducer: (all: Record<string, Decision>, more: Record<string, Decision>) => ({ ...all, ...more }),
    },
  ),

  /** The tenders with a decision, as they were when the report was written. */
  decided: z.array(z.custom<Tender>()).default(() => []),
  /** Publication numbers that the report includes. */
  reported: z.array(z.string()).default(() => []),
  /** Changes in tenders reported by an earlier run. The report shows them. */
  updates: z.array(z.custom<ReportedChange>()).default(() => []),
  report: z.string().nullable().default(null),
  /** What went wrong without stopping the run. */
  problems: list(),
  steps: total(),
  costUsd: total(),
});
export type AgentStateValue = typeof AgentState.State;

export function runMetrics(state: AgentStateValue): RunMetrics {
  const decided = new Set(finalDecisions(state).map((d) => d.publicationNumber));
  return {
    fetched: state.fetched,
    removed: state.removed,
    evaluated: state.evaluated.length,
    investigated: state.investigated.length,
    matched: matches(state).length,
    undecided: state.candidates.filter((number) => !decided.has(number)).length,
    steps: state.steps,
    costUsd: state.costUsd,
  };
}

export function matches(state: AgentStateValue): Decision[] {
  return Object.values(state.decisions).filter((d) => d.verdict === 'match');
}

/**
 * A rejection of the first look that gave the tender this score or more is a hesitant one. A plain rejection
 * scores 0, and the same title that scores 15 in one run is called unclear in the next.
 */
export const HESITANT_SCORE = 10;

export const byFirstLook = (d: Decision, verdict: Decision['verdict']) => d.verdict === verdict && d.decidedBy === 'evaluate';
export const isHesitantRejection = (d: Decision) => byFirstLook(d, 'reject') && d.score >= HESITANT_SCORE;

/**
 * Decisions to remember: rejections, and tenders that the report shows. Any other tender is judged again in
 * the next run instead of lost: an unclear one that was not looked into, and a hesitant rejection that got no
 * closer look, because a rejection that is remembered is never asked about again.
 */
export function finalDecisions(state: AgentStateValue): Decision[] {
  return Object.values(state.decisions).filter(
    (d) => (d.verdict === 'reject' && !isHesitantRejection(d)) || state.reported.includes(d.publicationNumber),
  );
}
