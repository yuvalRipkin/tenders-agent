import { DEFAULT_LIMITS } from '../graph/graph.ts';

/** The budget of a new run: the `--max-cost` flag, then `MAX_COST_USD`, then the one default. */
export function readMaxCost(flag?: string, env: Record<string, string | undefined> = process.env): number {
  return parseDollars(flag ?? (env['MAX_COST_USD'] || DEFAULT_LIMITS.maxCostUsd), '--max-cost or MAX_COST_USD');
}

/** `name` says in the error which setting is wrong. */
export function parseDollars(value: string | number, name: string): number {
  const usd = Number(value);
  if (!(usd > 0 && usd < Infinity)) throw new Error(`${name} must be a number of dollars above 0`);
  return usd;
}

/** Where the triage service is. compose.yaml sets it, and `pnpm paid:triage-service` listens on the other one. */
export const triageUrl = (env: Record<string, string | undefined> = process.env) => env['TRIAGE_URL'] || 'http://127.0.0.1:8020';
