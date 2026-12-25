import type { Profile } from '../profile.ts';
import type { Tender, TenderDetails } from '../source/tender.ts';
import type { Judgment } from './state.ts';

export interface ModelUse {
  model: string;
  inputTokens: number;
  /** Includes reasoning. */
  outputTokens: number;
}

/** An answer and what it cost. */
export interface Paid<T> {
  value: T;
  costUsd: number;
  /** Which model answered, for the trace. */
  use?: ModelUse;
  /** What was wrong with the answer, or why there is none. The run records it and goes on. */
  problem?: string;
}

/**
 * Every question the graph asks a model. Writing the report is not one of them (see `renderReport`). The graph knows no provider, so a provider is chosen
 * where this is implemented, and tests use a fake.
 */
export interface AgentModels {
  /** With no queries, the graph goes on to `refineSearch`. */
  planSearch(profile: Profile): Promise<Paid<string[]>>;
  evaluate(profile: Profile, tenders: readonly Tender[]): Promise<Paid<Judgment[]>>;
  /** Null when the model gave no usable answer. */
  investigate(profile: Profile, tender: TenderDetails): Promise<Paid<Judgment | null>>;
  /** Called when the searches so far gave too few matches. */
  refineSearch(profile: Profile, searched: readonly string[]): Promise<Paid<string[]>>;
}
