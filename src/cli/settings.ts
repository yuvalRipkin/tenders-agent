import { DEFAULT_LIMITS } from '../graph/graph.ts';

/** The budget of a new run: the `--max-cost` flag, then `MAX_COST_USD`, then the one default. */
export function readMaxCost(flag?: string, env: Record<string, string | undefined> = process.env): number {
  const maxCostUsd = Number(flag ?? (env['MAX_COST_USD'] || DEFAULT_LIMITS.maxCostUsd));
  if (!(maxCostUsd > 0 && maxCostUsd < Infinity)) {
    throw new Error('--max-cost or MAX_COST_USD must be a number of dollars above 0');
  }
  return maxCostUsd;
}
