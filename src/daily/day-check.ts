import { isVisitAllowed } from '../source/polite-fetcher.ts';
import type { DayCheck, DayResult } from '../store/days.ts';
import type { RunStatus } from '../store/runs.ts';
import type { Store } from '../store/store.ts';
import { nextRunAt, parseRunTime } from './schedule.ts';

const DAY_MS = 24 * 60 * 60_000;

const key = ({ day, result, failed = [] }: DayCheck) => [day, result, ...failed].join(' ');
const dayOf = (at: Date) => at.toISOString().slice(0, 10);

/** True until it is too late to start the sync of today. */
const canStillStart = (now: Date) => dayOf(nextRunAt(now, parseRunTime('04:00'), false)) === dayOf(now);

/** What can go wrong with a run, the one to tell first when several profiles had trouble. */
const RUN_PROBLEMS = ['run_failed', 'stopped', 'not_started'] as const;

/** Null while the work of the day is going on or can still start, for any of the profiles. */
export function dayResult(store: Store, day: string, now: Date, profileIds: readonly string[]): DayCheck | null {
  const synced = store.days.syncedOn(new Date(day));
  if (!synced) {
    const result = syncResult(store, day, now);
    return result && { day, result };
  }
  const results = profileIds.map((profileId) => ({ profileId, result: runResult(store, day, synced, now, profileId) }));
  if (results.some(({ result }) => result === null)) return null;
  const failed = results.filter(({ result }) => result !== 'ok').map(({ profileId }) => profileId);
  const result = RUN_PROBLEMS.find((problem) => results.some((r) => r.result === problem)) ?? 'ok';
  return failed.length > 0 ? { day, result, failed } : { day, result };
}

function runResult(store: Store, day: string, synced: string, now: Date, profileId: string): 'ok' | typeof RUN_PROBLEMS[number] | null {
  const isToday = day === dayOf(now);
  const statuses = settle(() => store.days.runStatusesOn(day, synced, profileId), () => store.runs.isRunWorking());
  if (statuses.includes('completed')) return 'ok';
  if (statuses.includes('running')) return null;
  // The schedule may still try it again.
  if (isToday && statuses.length > 0 && !store.days.isDayDone(now, [profileId])) return null;
  if (statuses.includes('stopped')) return 'stopped';
  if (statuses.includes('failed')) return 'run_failed';
  // After a sync, the schedule tries to start the run until the day is over.
  return isToday ? null : 'not_started';
}

/** For a day without a sync that worked. */
function syncResult(store: Store, day: string, now: Date): DayResult | null {
  const isToday = day === dayOf(now);
  const statuses = settle(() => store.days.syncStatusesOn(day), () => store.tenders.isSyncWorking());
  if (statuses.includes('running')) return null;
  if (statuses.includes('failed')) return 'sync_failed';
  // The schedule starts a sync that crashed again.
  if (isToday && (isVisitAllowed(now) || canStillStart(now))) return null;
  // One that ended while we looked is `completed`, and the next check sees it.
  if (statuses.includes('completed')) return null;
  return statuses.includes('stopped') ? 'stopped' : 'missed';
}

/**
 * A crash leaves `running` behind. The lock tells if a process still works. The statuses are read
 * again after the lock was free, because the work may have ended just before.
 */
function settle(read: () => RunStatus[], isWorking: () => boolean): (RunStatus | 'stopped')[] {
  const before = read();
  if (!before.includes('running') || isWorking()) return before;
  return read().map((status) => (status === 'running' ? 'stopped' : status));
}

/**
 * Alerts about the days that failed or had no run, also the days when this program was off. A day is
 * saved after its alert was sent, so an alert that could not be sent is tried again. Days before the
 * first check are not looked at.
 */
export class DayWatch {
  readonly #store: Store;
  readonly #profileIds: readonly string[];
  readonly #alert: (problems: DayCheck[]) => Promise<void>;
  /** A day that cannot be saved, for example on a full disk, must not be alerted again and again. */
  readonly #alerted = new Set<string>();

  constructor(store: Store, profileIds: readonly string[], alert: (problems: DayCheck[]) => Promise<void>) {
    this.#store = store;
    this.#profileIds = profileIds;
    this.#alert = alert;
  }

  async check(now: Date): Promise<void> {
    const checked = this.#store.days.checkedDays();
    const first = checked[0]?.day;
    if (!first) {
      // A server that was set up too late for today did not miss today.
      const day = dayOf(canStillStart(now) ? new Date(now.getTime() - DAY_MS) : now);
      this.#store.days.saveDayChecks([{ day, result: 'ok' }], now);
      return;
    }
    const today = dayOf(now);
    if (this.#store.days.syncedOn(now)) this.#store.days.expectRuns(today, this.#profileIds);
    const results: (DayCheck & { isNews: boolean; profileIds: readonly string[] })[] = [];
    for (let at = Date.parse(first); at <= now.getTime(); at += DAY_MS) {
      const day = dayOf(new Date(at));
      const before = checked.find((c) => c.day === day)?.result;
      const synced = this.#store.days.syncedOn(new Date(day)) !== null;
      const profileIds = synced ? this.#unsettled(day, before) : [];
      // After it was settled, a day changes only when a person synced by hand after a failed sync, or
      // added a business to the setting. Both start paid runs.
      if (before && profileIds.length === 0) continue;
      const result = dayResult(this.#store, day, now, profileIds);
      if (!result) continue;
      const isStillBad = result.result === 'ok' && before !== undefined && before !== 'sync_failed';
      results.push({ ...result, ...(isStillBad ? { result: before } : {}), isNews: result.result !== 'ok', profileIds });
    }
    const problems = results.filter((r) => r.isNews && !this.#alerted.has(key(r)));
    if (problems.length > 0) {
      await this.#alert(problems.map(({ day, result, failed }) => ({ day, result, ...(failed ? { failed } : {}) })));
      problems.forEach((problem) => this.#alerted.add(key(problem)));
    }
    if (results.length > 0) this.#store.days.saveDayChecks(results, now);
  }

  /** The profiles that this day needed a run for, and whose result is not known yet. */
  #unsettled(day: string, before: DayResult | undefined): readonly string[] {
    const expected = this.#store.days.expectedRuns(day);
    if (expected.length === 0) return before && before !== 'sync_failed' ? [] : this.#profileIds;
    return expected.filter(({ profileId, checked }) => !checked && this.#profileIds.includes(profileId)).map(({ profileId }) => profileId);
  }
}
