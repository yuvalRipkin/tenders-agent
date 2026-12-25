import { ReducedValue, StateSchema } from '@langchain/langgraph';
import { z } from 'zod';
import { ProfileSchema } from '../profile.ts';
import type { Tender } from '../source/tender.ts';
import type { ReportedChange } from '../store/store.ts';
import type { RemovalReason } from './filter.ts';

/** What a model answers about one tender. */
export const JudgmentSchema = z.object({
  publicationNumber: z.string(),
  verdict: z.enum(['match', 'reject', 'unclear']),
  /** How well the tender fits the profile. */
  score: z.number().int().min(0).max(100),
  confidence: z.number().min(0).max(1),
  reason: z.string().trim().min(1),
});
export type Judgment = z.output<typeof JudgmentSchema>;

export const DecisionSchema = JudgmentSchema.extend({
  decidedBy: z.enum(['evaluate', 'investigate']),
  /** What the model was shown. See `fingerprint`. */
  seen: z.string(),
});
export type Decision = z.output<typeof DecisionSchema>;

export const LimitsSchema = z.object({
  /** After this many steps the run stops looking and reports what it has. */
  maxSteps: z.number(),
  /** Checked between steps, so the last paid step can go over it. */
  maxCostUsd: z.number(),
  /** Fewer matches than this ask for a refined search. */
  minMatches: z.number(),
  maxRefinements: z.number(),
  /** Tenders per `evaluate` step. Each step is saved, so a crash loses at most one batch. */
  evaluateBatch: z.number(),
  /** Queries kept from one answer of `plan_search` or `refine_search`. */
  maxQueries: z.number(),
});
export type Limits = z.output<typeof LimitsSchema>;

export interface RunMetrics {
  /** Different tenders the searches found. */
  fetched: number;
  /** Tenders removed before a model saw them, by reason. */
  removed: Partial<Record<RemovalReason, number>>;
  /** Tenders a model was asked about. */
  evaluated: number;
  investigated: number;
  matched: number;
  /** Queries that were searched. Missing in runs from before it was recorded, like the next one. */
  searches?: number;
  /** Tenders that the run did not get to decide. The next run judges them. */
  undecided?: number;
  steps: number;
  costUsd: number;
}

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

  /** Queries that wait to be searched. `fetch` takes one at a time. */
  queries: z.array(z.string()).default(() => []),
  /** Queries that were searched. */
  searched: list(),
  refinements: total(),

  /** Every tender found in this run, once per publication number. */
  fetched: z.array(z.custom<Tender>()).default(() => []),
  /** The fetched tenders that a model may see. */
  candidates: z.array(z.custom<Tender>()).default(() => []),
  removed: z.custom<RunMetrics['removed']>().default(() => ({})),

  /** Publication numbers a model was asked about, also when it gave no usable answer. */
  evaluated: list(),
  investigated: list(),
  /** The latest decision for each publication number. */
  decisions: new ReducedValue(
    z.record(z.string(), DecisionSchema).default(() => ({})),
    {
      reducer: (all: Record<string, Decision>, more: Record<string, Decision>) => ({ ...all, ...more }),
    },
  ),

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
    fetched: state.fetched.length,
    removed: state.removed,
    evaluated: state.evaluated.length,
    investigated: state.investigated.length,
    matched: matches(state).length,
    searches: state.searched.length,
    undecided: state.candidates.filter((t) => !decided.has(t.publicationNumber)).length,
    steps: state.steps,
    costUsd: state.costUsd,
  };
}

export function matches(state: AgentStateValue): Decision[] {
  return Object.values(state.decisions).filter((d) => d.verdict === 'match');
}

/**
 * Decisions to remember: rejections, and tenders that the report shows. Any other tender, such
 * as an unclear one that was not looked into, is judged again in the next run instead of lost.
 */
export function finalDecisions(state: AgentStateValue): Decision[] {
  return Object.values(state.decisions).filter(
    (d) => d.verdict === 'reject' || state.reported.includes(d.publicationNumber),
  );
}
