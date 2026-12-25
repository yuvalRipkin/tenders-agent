import { isVisitAllowed } from './source/polite-fetcher.ts';

/** A run that starts later than this before the site closes would pay and read too little. */
const MIN_VISIT_MS = 30 * 60_000;

/** Minutes after midnight, UTC. The visiting hours are in UTC too, so summer time changes nothing. */
export function parseRunTime(text: string): number {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text);
  if (!m) throw new Error(`RUN_AT_UTC must look like 04:15, not ${text}`);
  const minute = Number(m[1]) * 60 + Number(m[2]);
  if (!hasTimeToVisit(new Date(minute * 60_000))) {
    throw new Error(`RUN_AT_UTC must be from 04:00 to 08:14 UTC, not ${text}: mr.gov.il closes at 08:45`);
  }
  return minute;
}

/**
 * When to start the next run. At most one a day: a day that already has a run, also a failed one
 * or one that a person started, gets no other. When the host was off at the planned time, the run
 * starts as soon as it is back, if the site is still open for long enough.
 */
export function nextRunAt(now: Date, runMinute: number, lastRun: Date | null): Date {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const planned = new Date(today + runMinute * 60_000);
  const tomorrow = new Date(planned.getTime() + 24 * 60 * 60_000);
  if (lastRun && lastRun.getTime() >= today) return tomorrow;
  if (now <= planned) return planned;
  return hasTimeToVisit(now) ? now : tomorrow;
}

function hasTimeToVisit(at: Date): boolean {
  return isVisitAllowed(at) && isVisitAllowed(new Date(at.getTime() + MIN_VISIT_MS));
}
