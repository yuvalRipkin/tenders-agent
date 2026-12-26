import type { Logger } from '../log.ts';
import { isVisitAllowed } from '../source/polite-fetcher.ts';
import type { DueRun } from '../store/days.ts';

const MINUTE_MS = 60_000;
/** Long enough for a short outage of the model provider to end. */
const RETRY_MS = 30 * MINUTE_MS;
/** A sync that starts later than this before the site closes would read too little. */
const MIN_VISIT_MS = 30 * MINUTE_MS;

/** Minutes after midnight, UTC. The visiting hours are in UTC too, so summer time changes nothing. */
export function parseRunTime(text: string): number {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text);
  if (!m) throw new Error(`RUN_AT_UTC must look like 04:15, not ${text}`);
  const minute = Number(m[1]) * 60 + Number(m[2]);
  if (!hasTimeToVisit(new Date(minute * MINUTE_MS))) {
    throw new Error(`RUN_AT_UTC must be from 04:00 to 08:14 UTC, not ${text}: mr.gov.il closes at 08:45`);
  }
  return minute;
}

/**
 * When to start the work of a day: the sync, and then the run. A day whose work is done, also when it
 * failed, gets no more (see `store.days.isDayDone`). When the host was off at the planned time, the run
 * starts as soon as it is back, if the site is still open for long enough.
 */
export function nextRunAt(now: Date, runMinute: number, doneToday: boolean): Date {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const planned = new Date(today + runMinute * MINUTE_MS);
  const tomorrow = new Date(planned.getTime() + 24 * 60 * 60_000);
  if (doneToday) return tomorrow;
  if (now <= planned) return planned;
  return hasTimeToVisit(now) ? now : tomorrow;
}

function hasTimeToVisit(at: Date): boolean {
  return isVisitAllowed(at) && isVisitAllowed(new Date(at.getTime() + MIN_VISIT_MS));
}

export interface DailyRuns {
  runMinute: number;
  now: () => Date;
  sleep: (ms: number) => Promise<unknown>;
  /** See `store.days.isDayDone`. A run is saved before its first paid call. */
  isDone: (day: Date) => boolean;
  isOnline: () => Promise<boolean>;
  /** True when the list was read on this day in UTC. */
  isSynced: (day: Date) => boolean;
  /** Reads mr.gov.il. Free. Gives null when it worked, or why it failed. */
  sync: () => Promise<string | null>;
  /** True when a run of this day failed and may be tried once more. See `store.days.runToRetry`. */
  willRetry: (day: Date) => boolean;
  /** Does the runs that are due. Gives null when all worked, or why one failed. See `doRuns`. */
  run: (day: Date) => Promise<string | null>;
  log: Pick<Logger, 'info' | 'warn' | 'error'>;
  /** Ends the schedule after the sync or run that is working now. */
  handOver?: AbortSignal;
}

/**
 * Does the due runs one after another, because they share a lock. One that fails does not hold up the
 * others. Gives null when all worked, or why some failed.
 */
export async function doRuns(due: readonly DueRun[], run: (due: DueRun) => Promise<string | null>, handOver?: AbortSignal): Promise<string | null> {
  const failures: string[] = [];
  for (const next of due) {
    // The new container does the rest.
    if (handOver?.aborted) break;
    const failure = await run(next);
    if (failure !== null) failures.push(`${next.profileId}: ${failure}`);
  }
  return failures.length === 0 ? null : failures.join(', ');
}

/**
 * Starts the daily runs, until `handOver`. It pays for at most one run a day for each profile. A failed
 * one is continued once, within its own budget.
 */
export async function runDaily({ runMinute, now, sleep, isDone, isOnline, isSynced, sync, willRetry, run, log, handOver }: DailyRuns): Promise<void> {
  let announced = 0;
  // The database is not read after `handOver`, because a newer version may have changed it.
  while (!handOver?.aborted) {
    const at = now();
    const isDoneNow = isDone(at);
    // After the sync the run needs no site, so the visiting hours no longer matter.
    const next = isSynced(at) && !isDoneNow ? at : nextRunAt(at, runMinute, isDoneNow);
    if (next > at) {
      if (next.getTime() !== announced) log.info({ next: next.toISOString() }, 'waiting for the next run');
      announced = next.getTime();
      // Short sleeps, because a long one is late after the host was suspended or its clock changed.
      await sleep(Math.min(next.getTime() - at.getTime(), MINUTE_MS));
      continue;
    }
    // A host that just woke up may have no network yet. A run would fail and use up the day.
    if (!(await isOnline())) {
      log.warn('no network yet, trying again in a minute');
      await sleep(MINUTE_MS);
      continue;
    }
    // A crash during the sync leaves the day open, and the next sync continues where it stopped.
    const syncFailure = isSynced(at) ? null : await sync();
    if (handOver?.aborted) return;
    const failure = isSynced(at) ? await run(at) : (syncFailure ?? 'the sync saved nothing');
    if (failure === null || handOver?.aborted) continue;
    if (isDone(at)) {
      // Not tried again by itself: the retry failed too, or the site refused and is not asked twice.
      log.error({ failure }, 'the daily work failed, and DEPLOY.md says how to continue it');
    } else if (willRetry(at)) {
      log.warn({ failure }, 'the daily run failed, trying once more in 30 minutes');
      await sleep(RETRY_MS);
    } else {
      // No run was saved, so nothing was paid. Another sync or run may be working.
      log.warn({ failure }, 'the daily work could not begin, trying again in 10 minutes');
      await sleep(10 * MINUTE_MS);
    }
  }
}
