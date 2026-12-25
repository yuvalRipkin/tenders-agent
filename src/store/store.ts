import type Database from 'better-sqlite3';
import { profileVersion, type Profile } from '../profile.ts';
import type { Tender } from '../source/tender.ts';
import { lockRuns } from './run-lock.ts';
import type { Decision, RunMetrics } from '../graph/state.ts';

export type RunStatus = 'running' | 'completed' | 'failed';

export interface RunRecord {
  id: string;
  profileId: string;
  status: RunStatus;
  startedAt: string;
  finishedAt: string | null;
  /** Why the run failed, or why the source cut a completed run short. */
  error: string | null;
  metrics: RunMetrics | null;
  report: string | null;
}

export interface RunResult {
  runId: string;
  profile: Profile;
  at: Date;
  /** Every tender that was read, including the ones the filter removed. */
  tenders: readonly Tender[];
  /** Publication numbers whose page this run asked for: the ones it is done with, and the rest. */
  pagesRead: readonly string[];
  pagesFailed: readonly string[];
  /** Each one must be about a tender in `tenders`. */
  decisions: readonly Decision[];
  metrics: RunMetrics;
  report: string | null;
  /** Why the source stopped answering before the run was done with it. */
  sourceFailure: string | null;
}

export interface Feedback {
  publicationNumber: string;
  profileId: string;
  relevant: boolean;
  note: string | null;
  createdAt: string;
}

/** What the agent remembers between runs. */
export class TenderStore {
  readonly #db: Database.Database;

  constructor(db: Database.Database) {
    this.#db = db;
  }

  /** Lets one run at a time work with this database. See `lockRuns`. */
  lockRuns(): () => void {
    return lockRuns(this.#db.name);
  }

  /**
   * Publication numbers that this profile must not judge again. A tender that was reported stays
   * decided. A rejection counts while the text it was judged by is unchanged. For a resumed run,
   * it also counts when a later run made it, because that run used the newer text.
   */
  decidedNumbers(profile: Profile, runId: string | null = null): Set<string> {
    const rows = this.#db
      .prepare(
        `SELECT publication_number FROM matches
         WHERE profile_id = ? AND (verdict <> 'reject' OR profile_version = ?
           OR decided_at > (SELECT started_at FROM runs WHERE id = ?))`,
      )
      .pluck()
      .all(profile.id, profileVersion(profile), runId) as string[];
    return new Set(rows);
  }

  /** Tenders whose page failed the last time it was asked for, oldest failure first. */
  unreadableNumbers(): string[] {
    return this.#db
      .prepare('SELECT publication_number FROM tenders WHERE page_failed_at IS NOT NULL ORDER BY page_failed_at')
      .pluck()
      .all() as string[];
  }

  /** Runs that were completed before this time. Their saved graph state is no longer needed. */
  completedBefore(time: Date): string[] {
    return this.#db
      .prepare(`SELECT id FROM runs WHERE status = 'completed' AND finished_at < ?`)
      .pluck()
      .all(time.toISOString()) as string[];
  }

  startRun(id: string, profileId: string, at: Date): void {
    this.#db
      .prepare(`INSERT INTO runs (id, profile_id, status, started_at) VALUES (?, ?, 'running', ?)`)
      .run(id, profileId, at.toISOString());
  }

  /** True when a run started on this day in UTC, for any profile, whether it succeeded or not. */
  hasRunOn(day: Date): boolean {
    const date = day.toISOString().slice(0, 10);
    return this.#db.prepare('SELECT 1 FROM runs WHERE substr(started_at, 1, 10) = ?').get(date) !== undefined;
  }

  /** The newest runs, newest first. */
  recentRuns(count: number): RunRecord[] {
    const ids = this.#db.prepare('SELECT id FROM runs ORDER BY started_at DESC LIMIT ?').pluck().all(count) as string[];
    return ids.flatMap((id) => this.getRun(id) ?? []);
  }

  /**
   * Marks a run as running again, after it failed or its process crashed. A crash leaves the run
   * as `running`, so hold the run lock: it proves that no process still works on the run.
   */
  reopenRun(id: string): void {
    const { changes } = this.#db
      .prepare(
        `UPDATE runs SET status = 'running', finished_at = NULL, error = NULL
         WHERE id = ? AND status <> 'completed'`,
      )
      .run(id);
    if (changes === 0) throw new Error(`No unfinished run ${id}`);
  }

  failRun(id: string, error: string, metrics: RunMetrics | null, at: Date): void {
    this.#db
      .prepare(
        `UPDATE runs SET status = 'failed', finished_at = ?, error = ?, metrics = ?
         WHERE id = ? AND status = 'running'`,
      )
      .run(at.toISOString(), error, metrics && JSON.stringify(metrics), id);
  }

  /** Saves everything a run learned, or nothing. Saving the same result again changes nothing. */
  completeRun(result: RunResult): void {
    const at = result.at.toISOString();
    const saveTender = this.#db.prepare(`
      INSERT INTO tenders (publication_number, title, type, publisher, status, status_text,
        procedure_number, published_on, updated_on, deadline, url, first_seen_at, last_seen_at)
      VALUES (@publicationNumber, @title, @type, @publisher, @status, @statusText,
        @procedureNumber, @publishedOn, @updatedOn, @deadline, @url, @at, @at)
      ON CONFLICT (publication_number) DO UPDATE SET
        title = excluded.title, type = excluded.type, publisher = excluded.publisher,
        status = excluded.status, status_text = excluded.status_text,
        procedure_number = excluded.procedure_number, published_on = excluded.published_on,
        updated_on = excluded.updated_on, deadline = excluded.deadline, url = excluded.url,
        last_seen_at = excluded.last_seen_at
      -- A resumed run can hold an older record than the one a later run saved.
      WHERE coalesce(excluded.updated_on, '') >= coalesce(tenders.updated_on, '')`);
    const savePageFailed = this.#db.prepare('UPDATE tenders SET page_failed_at = ? WHERE publication_number = ?');
    // A reported tender keeps its decision. A rejection is replaced only by one
    // from a changed profile, and never by a resumed run that started before it.
    const saveDecision = this.#db.prepare(`
      INSERT INTO matches (publication_number, profile_id, profile_version, run_id, verdict, score, confidence,
        reason, decided_by, status, deadline, decided_at)
      VALUES (@publicationNumber, @profileId, @profileVersion, @runId, @verdict, @score, @confidence,
        @reason, @decidedBy, @status, @deadline, @at)
      ON CONFLICT (publication_number, profile_id) DO UPDATE SET
        profile_version = excluded.profile_version, run_id = excluded.run_id,
        verdict = excluded.verdict, score = excluded.score, confidence = excluded.confidence,
        reason = excluded.reason, decided_by = excluded.decided_by, status = excluded.status,
        deadline = excluded.deadline, decided_at = excluded.decided_at
      WHERE matches.verdict = 'reject' AND matches.profile_version <> excluded.profile_version
        AND matches.decided_at <= (SELECT started_at FROM runs WHERE id = excluded.run_id)`);
    const finish = this.#db.prepare(`
      UPDATE runs SET status = 'completed', finished_at = ?, error = ?, metrics = ?, report = ?
      WHERE id = ?`);

    this.#db
      .transaction(() => {
        const byNumber = new Map<string, Tender>();
        for (const tender of result.tenders) {
          byNumber.set(tender.publicationNumber, tender);
          saveTender.run({ ...tender, at });
        }
        for (const number of result.pagesRead) savePageFailed.run(null, number);
        for (const number of result.pagesFailed) savePageFailed.run(at, number);
        for (const decision of result.decisions) {
          const tender = byNumber.get(decision.publicationNumber);
          if (!tender) throw new Error(`Decision about an unknown tender ${decision.publicationNumber}`);
          saveDecision.run({
            ...decision,
            profileId: result.profile.id,
            profileVersion: profileVersion(result.profile),
            runId: result.runId,
            status: tender.status,
            deadline: tender.deadline,
            at,
          });
        }
        const { changes } = finish.run(at, result.sourceFailure, JSON.stringify(result.metrics), result.report, result.runId);
        if (changes === 0) throw new Error(`Unknown run ${result.runId}`);
      })
      .immediate();
  }

  getRun(id: string): RunRecord | null {
    const row = this.#db
      .prepare(
        `SELECT id, profile_id AS profileId, status, started_at AS startedAt,
           finished_at AS finishedAt, error, metrics, report
         FROM runs WHERE id = ?`,
      )
      .get(id) as (Omit<RunRecord, 'metrics'> & { metrics: string | null }) | undefined;
    if (!row) return null;
    return { ...row, metrics: row.metrics ? (JSON.parse(row.metrics) as RunMetrics) : null };
  }

  addFeedback(feedback: Omit<Feedback, 'createdAt'>, at: Date): void {
    this.#db
      .prepare(
        `INSERT INTO feedback (publication_number, profile_id, relevant, note, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        feedback.publicationNumber,
        feedback.profileId,
        feedback.relevant ? 1 : 0,
        feedback.note,
        at.toISOString(),
      );
  }

  /** Oldest first. */
  listFeedback(profileId: string): Feedback[] {
    const rows = this.#db
      .prepare(
        `SELECT publication_number AS publicationNumber, profile_id AS profileId, relevant, note,
           created_at AS createdAt
         FROM feedback WHERE profile_id = ? ORDER BY id`,
      )
      .all(profileId) as (Omit<Feedback, 'relevant'> & { relevant: number })[];
    return rows.map((row) => ({ ...row, relevant: row.relevant === 1 }));
  }
}
