import type Database from 'better-sqlite3';
import type { Tender } from '../source/tender.ts';
import type { Decision, RunMetrics } from '../graph/state.ts';

export type RunStatus = 'running' | 'completed' | 'failed';

export interface RunRecord {
  id: string;
  profileId: string;
  status: RunStatus;
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
  metrics: RunMetrics | null;
  report: string | null;
}

export interface RunResult {
  runId: string;
  profileId: string;
  at: Date;
  /** Every tender that was read, including the ones the filter removed. */
  tenders: readonly Tender[];
  /** Each one must be about a tender in `tenders`. */
  decisions: readonly Decision[];
  metrics: RunMetrics;
  report: string | null;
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

  /** Publication numbers that already have a decision for this profile. */
  decidedNumbers(profileId: string): Set<string> {
    const rows = this.#db
      .prepare('SELECT publication_number FROM matches WHERE profile_id = ?')
      .pluck()
      .all(profileId) as string[];
    return new Set(rows);
  }

  startRun(id: string, profileId: string, at: Date): void {
    this.#db
      .prepare(`INSERT INTO runs (id, profile_id, status, started_at) VALUES (?, ?, 'running', ?)`)
      .run(id, profileId, at.toISOString());
  }

  /**
   * Marks a failed run as running again. A process that crashed leaves its run as `running`.
   * Pass `crashed` for such a run, after making sure that no process still works on it.
   */
  reopenRun(id: string, { crashed = false } = {}): void {
    const { changes } = this.#db
      .prepare(
        `UPDATE runs SET status = 'running', finished_at = NULL, error = NULL
         WHERE id = ? AND status = ?`,
      )
      .run(id, crashed ? 'running' : 'failed');
    if (changes === 0) throw new Error(`No ${crashed ? 'running' : 'failed'} run ${id}`);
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
    // The first decision stands: a tender is judged and reported once per profile.
    const saveDecision = this.#db.prepare(`
      INSERT INTO matches (publication_number, profile_id, run_id, verdict, score, confidence,
        reason, decided_by, status, deadline, decided_at)
      VALUES (@publicationNumber, @profileId, @runId, @verdict, @score, @confidence,
        @reason, @decidedBy, @status, @deadline, @at)
      ON CONFLICT (publication_number, profile_id) DO NOTHING`);
    const finish = this.#db.prepare(`
      UPDATE runs SET status = 'completed', finished_at = ?, error = NULL, metrics = ?, report = ?
      WHERE id = ?`);

    this.#db
      .transaction(() => {
        const byNumber = new Map<string, Tender>();
        for (const tender of result.tenders) {
          byNumber.set(tender.publicationNumber, tender);
          saveTender.run({ ...tender, at });
        }
        for (const decision of result.decisions) {
          const tender = byNumber.get(decision.publicationNumber);
          if (!tender) throw new Error(`Decision about an unknown tender ${decision.publicationNumber}`);
          saveDecision.run({
            ...decision,
            profileId: result.profileId,
            runId: result.runId,
            status: tender.status,
            deadline: tender.deadline,
            at,
          });
        }
        const { changes } = finish.run(at, JSON.stringify(result.metrics), result.report, result.runId);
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
