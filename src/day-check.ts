import { nextRunAt, parseRunTime } from './schedule.ts';
import { isVisitAllowed } from './source/polite-fetcher.ts';
import type { RunStatus, TenderStore } from './store/store.ts';

/** How the daily work of one day ended. Everything except `ok` needs an alert. */
export type DayResult = 'ok' | 'missed' | 'sync_failed' | 'not_started' | 'run_failed' | 'no_search' | 'stopped';

export interface DayCheck {
  /** In UTC, such as 2026-12-26. */
  day: string;
  result: DayResult;
}

const DAY_MS = 24 * 60 * 60_000;

const key = ({ day, result }: DayCheck) => `${day} ${result}`;
const dayOf = (at: Date) => at.toISOString().slice(0, 10);

/** True until it is too late to start the sync of today. */
const canStillStart = (now: Date) => dayOf(nextRunAt(now, parseRunTime('04:00'), false)) === dayOf(now);

/** Null while the work of the day is going on or can still start. */
export function dayResult(store: TenderStore, day: string, now: Date): DayResult | null {
  const isToday = day === dayOf(now);
  const synced = store.syncedOn(new Date(day));
  if (synced) {
    const statuses = settle(() => store.runStatusesOn(day, synced), () => store.isRunWorking());
    if (statuses.includes('completed')) return store.searchedOn(day, synced) ? 'ok' : 'no_search';
    if (statuses.includes('running')) return null;
    // The schedule may still try it again.
    if (isToday && statuses.length > 0 && !store.isDayDone(now)) return null;
    if (statuses.includes('stopped')) return 'stopped';
    if (statuses.includes('failed')) return 'run_failed';
    // After a sync, the schedule tries to start the run until the day is over.
    return isToday ? null : 'not_started';
  }
  const statuses = settle(() => store.syncStatusesOn(day), () => store.isSyncWorking());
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
  readonly #store: TenderStore;
  readonly #alert: (problems: DayCheck[]) => Promise<void>;
  /** A day that cannot be saved, for example on a full disk, must not be alerted again and again. */
  readonly #alerted = new Set<string>();

  constructor(store: TenderStore, alert: (problems: DayCheck[]) => Promise<void>) {
    this.#store = store;
    this.#alert = alert;
  }

  async check(now: Date): Promise<void> {
    const checked = this.#store.checkedDays();
    const first = checked[0]?.day;
    if (!first) {
      // A server that was set up too late for today did not miss today.
      const day = dayOf(canStillStart(now) ? new Date(now.getTime() - DAY_MS) : now);
      this.#store.saveDayChecks([{ day, result: 'ok' }], now);
      return;
    }
    const results: DayCheck[] = [];
    for (let at = Date.parse(first); at <= now.getTime(); at += DAY_MS) {
      const day = dayOf(new Date(at));
      const before = checked.find((c) => c.day === day)?.result;
      // A person can sync again by hand after a failed sync, and then the paid run of the day starts.
      if (before && !(before === 'sync_failed' && this.#store.syncedOn(new Date(day)))) continue;
      const result = dayResult(this.#store, day, now);
      if (result) results.push({ day, result });
    }
    const problems = results.filter((r) => r.result !== 'ok' && !this.#alerted.has(key(r)));
    if (problems.length > 0) {
      await this.#alert(problems);
      problems.forEach((problem) => this.#alerted.add(key(problem)));
    }
    if (results.length > 0) this.#store.saveDayChecks(results, now);
  }
}
