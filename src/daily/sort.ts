import type { Logger } from '../log.ts';
import type { AskModel } from '../models/ask.ts';
import type { OnRequest } from '../models/provider.ts';
import { askInBatches } from '../models/sorter.ts';
import type { Store } from '../store/store.ts';

/**
 * The most that one sorting may cost. All open tenders cost about a cent, and the new ones of a day far
 * less. Fixed here, and not a setting, so that a change is reviewed.
 */
export const SORT_MAX_COST_USD = 0.05;

export interface SortDeps {
  store: Store;
  /** Such as `modelFromEnvironment`. Before each request it must call `onRequest`, which can refuse it. */
  connect: (onRequest: OnRequest) => AskModel;
  now: () => Date;
  log: Logger;
  maxCostUsd?: number;
}

class SortBudgetError extends Error {}

/**
 * Gives every open tender its types of business. Each tender is sorted once, for all profiles, and again only
 * when its text or the list of types changed. It decides nothing about what the agent judges or reports.
 */
export async function sortTenders({ store, connect, now, log, maxCostUsd = SORT_MAX_COST_USD }: SortDeps): Promise<{ sorted: number; left: number; costUsd: number }> {
  let costUsd = 0;
  let sorted = 0;
  const ask = connect((highest) => {
    if (costUsd + highest > maxCostUsd) throw new SortBudgetError(`Sorting stopped before $${maxCostUsd}`);
  });
  const waiting = store.types.toSort(now());
  try {
    for await (const { tenders, value, problem, costUsd: cost } of askInBatches(ask, waiting)) {
      costUsd += cost;
      if (problem) log.warn({ problem }, 'problem');
      // Saved at once, because it was paid for.
      const done = tenders.flatMap((shown) => {
        const types = value.get(shown.publicationNumber);
        return types ? [{ shown, types }] : [];
      });
      store.types.save(done, now());
      sorted += done.length;
    }
  } catch (error) {
    if (!(error instanceof SortBudgetError)) throw error;
    log.warn({ maxCostUsd }, 'sorting stopped at its budget, and goes on next time');
  }
  const result = { sorted, left: waiting.length - sorted, costUsd };
  log.info(result, 'sorting finished');
  return result;
}
