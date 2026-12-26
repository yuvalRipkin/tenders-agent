import type Database from 'better-sqlite3';
import type { RunStatus } from './runs.ts';

/** How the daily work of one day ended. Everything except `ok` needs an alert. */
export type DayResult = 'ok' | 'missed' | 'sync_failed' | 'not_started' | 'run_failed' | 'stopped';

export interface DayCheck {
  /** In UTC, such as 2026-12-26. */
  day: string;
  result: DayResult;
  /** The ids of the profiles whose run did not work, when that was the problem. It is not saved. */
  failed?: string[];
}

/** A daily run that is still to do: a new one, or the failed one to continue. */
export interface DueRun {
  profileId: string;
  resume: string | null;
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
   * True when the daily work of this day in UTC is done for each of these profiles: a run started after
   * the first sync of the day that read the list, and it succeeded or is not tried again. Also true when
   * mr.gov.il could not be read that day, because it is not asked again by itself.
   */
  isDayDone(day: Date, profileIds: readonly string[]): boolean {
    return this.syncedOn(day) ? this.dueRuns(day, profileIds).length === 0 : this.isSyncFailed(day);
  }

  /** The runs that this day still needs, at most one for each profile. Only after its sync. */
  dueRuns(day: Date, profileIds: readonly string[]): DueRun[] {
    return profileIds.flatMap((profileId) => {
      const resume = this.runToRetry(day, profileId);
      return resume !== null || this.#runsAfterSync(day, profileId).length === 0 ? [{ profileId, resume }] : [];
    });
  }

  /** True when a sync of this day failed, whether or not another one worked. */
  isSyncFailed(day: Date): boolean {
    return (
      this.#db
        .prepare(`SELECT 1 FROM syncs WHERE status = 'failed' AND substr(started_at, 1, 10) = ?`)
        .get(utcDay(day)) !== undefined
    );
  }

  /**
   * The daily run of this profile on this day, when it failed or its process crashed and it was not tried again yet.
   * Null when another run of that day succeeded. A run that is still working looks like a crashed
   * one, but it holds the run lock, so it cannot be resumed.
   */
  runToRetry(day: Date, profileId: string): string | null {
    const runs = this.#runsAfterSync(day, profileId);
    if (runs.some((run) => run.status === 'completed')) return null;
    return runs.find((run) => run.automatic && run.attempts < MAX_ATTEMPTS)?.id ?? null;
  }

  #runsAfterSync(day: Date, profileId: string): DailyRun[] {
    return this.#db
      .prepare(
        `SELECT id, status, automatic, attempts FROM runs
         WHERE started_at >= ? AND substr(started_at, 1, 10) = ? AND profile_id = ? ORDER BY started_at`,
      )
      .all(this.syncedOn(day), utcDay(day), profileId) as DailyRun[];
  }

  /** The statuses of the runs for this profile that started on this day in UTC, after its sync ended. */
  runStatusesOn(day: string, synced: string, profileId: string): RunStatus[] {
    return this.#db
      .prepare('SELECT status FROM runs WHERE started_at >= ? AND substr(started_at, 1, 10) = ? AND profile_id = ?')
      .pluck()
      .all(synced, day, profileId) as RunStatus[];
  }

  syncStatusesOn(day: string): RunStatus[] {
    return this.#db.prepare('SELECT status FROM syncs WHERE substr(started_at, 1, 10) = ?').pluck().all(day) as RunStatus[];
  }

  /** What `saveDayChecks` saved, oldest first. */
  checkedDays(): DayCheck[] {
    return this.#db.prepare('SELECT day, result FROM day_checks ORDER BY day').all() as DayCheck[];
  }

  /** `profileIds` are those that the check was about. Their part of the day is settled. */
  saveDayChecks(checks: readonly (DayCheck & { profileIds?: readonly string[] })[], at: Date): void {
    const save = this.#db.prepare('INSERT OR REPLACE INTO day_checks (day, result, checked_at) VALUES (?, ?, ?)');
    const settle = this.#db.prepare('INSERT OR REPLACE INTO day_profiles (day, profile_id, checked) VALUES (?, ?, 1)');
    this.#db
      .transaction(() => checks.forEach(({ day, result, profileIds = [] }) => {
        save.run(day, result, at.toISOString());
        profileIds.forEach((id) => settle.run(day, id));
      }))
      .immediate();
  }

  /** Remembers that this day needs a run for each of these profiles, also when the setting changes later. */
  expectRuns(day: string, profileIds: readonly string[]): void {
    const known = new Set(this.expectedRuns(day).map(({ profileId }) => profileId));
    const save = this.#db.prepare('INSERT OR IGNORE INTO day_profiles (day, profile_id) VALUES (?, ?)');
    profileIds.filter((id) => !known.has(id)).forEach((id) => save.run(day, id));
  }

  expectedRuns(day: string): { profileId: string; checked: boolean }[] {
    const rows = this.#db.prepare('SELECT profile_id AS profileId, checked FROM day_profiles WHERE day = ?').all(day) as { profileId: string; checked: number }[];
    return rows.map(({ profileId, checked }) => ({ profileId, checked: checked === 1 }));
  }
}
