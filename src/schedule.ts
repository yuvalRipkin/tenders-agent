import type { Logger } from './log.ts';
import { isVisitAllowed } from './source/polite-fetcher.ts';

const MINUTE_MS = 60_000;
/** A run that starts later than this before the site closes would pay and read too little. */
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
 * When to start the next run. At most one a day: a day that already has a run, also a failed one
 * or one that a person started, gets no other. When the host was off at the planned time, the run
 * starts as soon as it is back, if the site is still open for long enough.
 */
export function nextRunAt(now: Date, runMinute: number, ranToday: boolean): Date {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const planned = new Date(today + runMinute * MINUTE_MS);
  const tomorrow = new Date(planned.getTime() + 24 * 60 * 60_000);
  if (ranToday) return tomorrow;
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
  /** True when a run was saved on this day in UTC. A run is saved before its first paid call. */
  ranOn: (day: Date) => boolean;
  isOnline: () => Promise<boolean>;
  /** Runs the agent once. Gives null when it worked, or why it failed. */
  run: () => Promise<string | null>;
  log: Pick<Logger, 'info' | 'warn' | 'error'>;
}

/** Starts the daily runs, and never returns. It pays for at most one run a day. */
export async function runDaily({ runMinute, now, sleep, ranOn, isOnline, run, log }: DailyRuns): Promise<never> {
  let announced = 0;
  for (;;) {
    const at = now();
    const next = nextRunAt(at, runMinute, ranOn(at));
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
    const failure = await run();
    if (failure === null) continue;
    if (ranOn(at)) {
      // Not tried again by itself: it may have been billed, so a person decides.
      log.error({ failure }, 'the daily run failed, and DEPLOY.md says how to continue it');
    } else {
      // Nothing was saved, so nothing was paid. Another run may be working.
      log.warn({ failure }, 'the daily run could not begin, trying again in 10 minutes');
      await sleep(10 * MINUTE_MS);
    }
  }
}
