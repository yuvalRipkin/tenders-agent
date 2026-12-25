import { ReducedValue, StateSchema } from '@langchain/langgraph';
import { z } from 'zod';
import type { Tender } from '../source/tender.ts';
import type { RemovalReason } from './filter.ts';

/** The business the agent works for. */
export const ProfileSchema = z.object({
  /** Decisions are remembered per id. Use a new id when the business changes enough to judge again. */
  id: z.string().trim().min(1),
  /** What to look for, in free language. */
  goal: z.string().trim().min(1),
  /** What the business does, in free language. */
  description: z.string().trim().min(1),
  /** Words or phrases that rule a tender out when its title contains them. */
  exclusions: z.array(z.string().trim().min(1)).default([]),
});
export type Profile = z.output<typeof ProfileSchema>;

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
});
export type Decision = z.output<typeof DecisionSchema>;

export interface RunMetrics {
  /** Different tenders read from the source. */
  fetched: number;
  /** Tenders removed before a model saw them, by reason. */
  removed: Partial<Record<RemovalReason, number>>;
  /** Tenders a model was asked about. */
  evaluated: number;
  investigated: number;
  matched: number;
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

  /** Queries that wait to be searched. `fetch` takes one at a time. */
  queries: z.array(z.string()).default(() => []),
  /** Queries that were searched. */
  searched: list(),
  refinements: total(),

  /** Every tender read in this run, once per publication number. */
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

  /** Why the source cannot be asked again in this run. Null while it can. */
  sourceFailure: z.string().nullable().default(null),

  /** Publication numbers that the report includes. */
  reported: z.array(z.string()).default(() => []),
  report: z.string().nullable().default(null),
  /** What went wrong without stopping the run. */
  problems: list(),
  steps: total(),
  costUsd: total(),
});
export type AgentStateValue = typeof AgentState.State;

export function runMetrics(state: AgentStateValue): RunMetrics {
  return {
    fetched: state.fetched.length,
    removed: state.removed,
    evaluated: state.evaluated.length,
    investigated: state.investigated.length,
    matched: matches(state).length,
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
