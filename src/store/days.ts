import type Database from 'better-sqlite3';
import type { RunStatus } from './runs.ts';

/** How the daily work of one day ended. Everything except `ok` needs an alert. */
export type DayResult = 'ok' | 'missed' | 'sync_failed' | 'not_started' | 'run_failed' | 'stopped';

export interface DayCheck {
  /** In UTC, such as 2026-12-26. */
  day: string;
  result: DayResult;
}

/** The date in UTC, such as 2026-12-26. */
export const utcDay = (at: Date) => at.toISOString().slice(0, 10);

interface DailyRun {
  id: string;
  status: RunStatus;
  automatic: number;
  attempts: number;
}

/** The daily run is tried once more by itself. Yuval approved this on 2026-12-25. */
const MAX_ATTEMPTS = 2;

/** How the daily work went, counted in days of UTC. */
export class DayStore {
  readonly #db: Database.Database;

  constructor(db: Database.Database) {
    this.#db = db;
  }

  /** When the first sync of this day in UTC that read the list ended. Null when there was none. */
  syncedOn(day: Date): string | null {
    const finishedAt = this.#db
      .prepare(`SELECT min(finished_at) FROM syncs WHERE status = 'completed' AND substr(started_at, 1, 10) = ?`)
      .pluck()
      .get(utcDay(day)) as string | null;
    return finishedAt;
  }

  /**
   * True when the daily work of this day in UTC is done: a run started after the first sync of the
   * day that read the list, and it succeeded or is not tried again. Also true when mr.gov.il could not be
   * read that day, because it is not asked again by itself.
   */
  isDayDone(day: Date): boolean {
    const synced = this.syncedOn(day);
    if (synced) {
      return this.#runsAfterSync(day).length > 0 && this.runToRetry(day) === null;
    }
    return (
      this.#db
        .prepare(`SELECT 1 FROM syncs WHERE status = 'failed' AND substr(started_at, 1, 10) = ?`)
        .get(utcDay(day)) !== undefined
    );
  }

  /**
   * The daily run of this day, when it failed or its process crashed and it was not tried again yet.
   * Null when another run of that day succeeded. A run that is still working looks like a crashed
   * one, but it holds the run lock, so it cannot be resumed.
   */
  runToRetry(day: Date): string | null {
    const runs = this.#runsAfterSync(day);
    if (runs.some((run) => run.status === 'completed')) return null;
    return runs.find((run) => run.automatic && run.attempts < MAX_ATTEMPTS)?.id ?? null;
  }

  #runsAfterSync(day: Date): DailyRun[] {
    return this.#db
      .prepare(
        `SELECT id, status, automatic, attempts FROM runs
         WHERE started_at >= ? AND substr(started_at, 1, 10) = ? ORDER BY started_at`,
      )
      .all(this.syncedOn(day), utcDay(day)) as DailyRun[];
  }

  /** The statuses of the runs that started on this day in UTC, after its sync ended. */
  runStatusesOn(day: string, synced: string): RunStatus[] {
    return this.#db
      .prepare('SELECT status FROM runs WHERE started_at >= ? AND substr(started_at, 1, 10) = ?')
      .pluck()
      .all(synced, day) as RunStatus[];
  }

  syncStatusesOn(day: string): RunStatus[] {
    return this.#db.prepare('SELECT status FROM syncs WHERE substr(started_at, 1, 10) = ?').pluck().all(day) as RunStatus[];
  }

  /** What `saveDayChecks` saved, oldest first. */
  checkedDays(): DayCheck[] {
    return this.#db.prepare('SELECT day, result FROM day_checks ORDER BY day').all() as DayCheck[];
  }

  saveDayChecks(checks: readonly DayCheck[], at: Date): void {
    const save = this.#db.prepare('INSERT OR REPLACE INTO day_checks (day, result, checked_at) VALUES (?, ?, ?)');
    this.#db.transaction(() => checks.forEach(({ day, result }) => save.run(day, result, at.toISOString()))).immediate();
  }
}
