import type Database from 'better-sqlite3';
import { isRunWorking, lockRuns } from './run-lock.ts';
import { profileVersion, type Profile } from '../profile.ts';
import type { RemovalReason } from '../tender/filter.ts';
import type { Decision } from '../tender/judgment.ts';
import type { Tender } from '../tender/tender.ts';

export type RunStatus = 'running' | 'completed' | 'failed';

export interface RunMetrics {
  /** Tenders that the database holds as open. */
  fetched: number;
  /** Tenders removed before a model saw them, by reason. */
  removed: Partial<Record<RemovalReason, number>>;
  /** Tenders a model was asked about. */
  evaluated: number;
  investigated: number;
  matched: number;
  /** Tenders that the run did not get to decide. The next run judges them. Missing in runs from before it was recorded. */
  undecided?: number;
  steps: number;
  costUsd: number;
}

export interface RunRecord {
  id: string;
  profileId: string;
  status: RunStatus;
  startedAt: string;
  finishedAt: string | null;
  /** Why the run failed. */
  error: string | null;
  metrics: RunMetrics | null;
  report: string | null;
}

/** A tender that was reported, and what changed since. */
export interface ReportedChange {
  tender: Tender;
  /** What the report said. */
  before: Pick<Tender, 'status' | 'deadline'>;
}

export interface RunResult {
  runId: string;
  profile: Profile;
  at: Date;
  /** The tenders of the decisions, as they were when the report was written. */
  tenders: readonly Tender[];
  decisions: readonly Decision[];
  /** Publication numbers a model was asked about. Those without a decision wait for a later run. */
  evaluated: readonly string[];
  investigated: readonly string[];
  /** Changes in tenders reported earlier, which this report shows. */
  updates: readonly ReportedChange[];
  metrics: RunMetrics;
  report: string | null;
}

/**
 * - `step`: a node of the graph
 * - `model`: one question to a model
 * - `tool`: one use of the saved tenders and the memory
 * - `choice`: which step the agent chose next, and the facts it chose by
 */
export type TraceKind = 'step' | 'model' | 'tool' | 'choice';

export interface TraceEvent {
  id: number;
  /** The step that made this call. Null for a step and for a choice. */
  stepId: number | null;
  kind: TraceKind;
  name: string;
  startedAt: string;
  /** Null when it never ended, because the process was killed. */
  ms: number | null;
  costUsd: number;
  error: string | null;
  data: Record<string, unknown>;
}

/** What each run did, what it reported, and whether a person approved the report. */
export class RunStore {
  readonly #db: Database.Database;

  constructor(db: Database.Database) {
    this.#db = db;
  }

  /** Lets one run at a time work with this database. See `lockRuns`. */
  lockRuns(): () => void {
    return lockRuns(this.#db.name);
  }

  /** True while a process holds the lock. A row that says `running` without it was left by a crash. */
  isRunWorking(): boolean {
    return isRunWorking(this.#db.name);
  }

  /** `input` is what the run needs to start over, as JSON. */
  startRun(id: string, profileId: string, at: Date, { automatic = false, input = null }: { automatic?: boolean; input?: string | null } = {}): void {
    this.#db
      .prepare(`INSERT INTO runs (id, profile_id, status, started_at, automatic, input) VALUES (?, ?, 'running', ?, ?, ?)`)
      .run(id, profileId, at.toISOString(), automatic ? 1 : 0, input);
  }

  /**
   * Marks a run as running again, after it failed or its process crashed. A crash leaves the run
   * as `running`, so hold the run lock: it proves that no process still works on the run.
   */
  reopenRun(id: string): void {
    const { changes } = this.#db
      .prepare(
        `UPDATE runs SET status = 'running', finished_at = NULL, error = NULL,
           attempts = attempts + 1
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

  /**
   * Remembers the most that a request of this run can cost, before it is sent. The next step sets it
   * to 0, because by then the saved state of the run holds the real cost.
   */
  setPendingCost(id: string, usd: number): void {
    this.#db.prepare('UPDATE runs SET pending_usd = ? WHERE id = ?').run(usd, id);
  }

  /** What a resumed run needs besides its saved state. */
  resumeInfo(id: string): { pendingUsd: number; input: string | null } | null {
    const row = this.#db.prepare('SELECT pending_usd AS pendingUsd, input FROM runs WHERE id = ?').get(id);
    return (row as { pendingUsd: number; input: string | null } | undefined) ?? null;
  }

  /** Saves everything a run learned, or nothing. Saving the same result again changes nothing. */
  completeRun(result: RunResult): void {
    const at = result.at.toISOString();
    // A reported tender keeps its decision. A rejection is replaced only by one
    // about a changed profile or tender, and never by a resumed run that started before it.
    const saveDecision = this.#db.prepare(`
      INSERT INTO matches (publication_number, profile_id, profile_version, run_id, verdict, score, confidence,
        reason, decided_by, seen, status, deadline, decided_at)
      VALUES (@publicationNumber, @profileId, @profileVersion, @runId, @verdict, @score, @confidence,
        @reason, @decidedBy, @seen, @status, @deadline, @at)
      ON CONFLICT (publication_number, profile_id) DO UPDATE SET
        profile_version = excluded.profile_version, run_id = excluded.run_id,
        verdict = excluded.verdict, score = excluded.score, confidence = excluded.confidence,
        reason = excluded.reason, decided_by = excluded.decided_by, seen = excluded.seen,
        status = excluded.status, deadline = excluded.deadline, decided_at = excluded.decided_at
      WHERE matches.verdict = 'reject'
        AND (matches.profile_version <> excluded.profile_version OR matches.seen <> excluded.seen)
        AND matches.decided_at <= (SELECT started_at FROM runs WHERE id = excluded.run_id)`);
    // Only over what the report compared with, because a resumed run can be older than the last report.
    const saveUpdate = this.#db.prepare(
      `UPDATE matches SET status = ?, deadline = ?
       WHERE publication_number = ? AND profile_id = ? AND status = ? AND deadline IS ?`,
    );
    const showUpdate = this.#db.prepare('INSERT OR IGNORE INTO report_updates (run_id, publication_number) VALUES (?, ?)');
    const forget = this.#db.prepare('DELETE FROM undecided WHERE publication_number = ? AND profile_id = ?');
    const saveAsked = this.#db.prepare(`
      INSERT INTO undecided (publication_number, profile_id, evaluated_at, investigated_at)
      VALUES (@number, @profileId, @at, iif(@investigated, @at, NULL))
      ON CONFLICT (publication_number, profile_id) DO UPDATE SET
        evaluated_at = excluded.evaluated_at,
        investigated_at = coalesce(excluded.investigated_at, investigated_at)`);
    const finish = this.#db.prepare(`
      UPDATE runs SET status = 'completed', finished_at = ?, error = NULL, metrics = ?, report = ?
      WHERE id = ?`);

    this.#db
      .transaction(() => {
        const byNumber = new Map(result.tenders.map((t) => [t.publicationNumber, t]));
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
        const decided = new Set(result.decisions.map((d) => d.publicationNumber));
        const investigated = new Set(result.investigated);
        for (const number of result.evaluated) {
          if (decided.has(number)) forget.run(number, result.profile.id);
          else saveAsked.run({ number, profileId: result.profile.id, at, investigated: investigated.has(number) ? 1 : 0 });
        }
        for (const { tender, before } of result.updates) {
          showUpdate.run(result.runId, tender.publicationNumber);
          saveUpdate.run(
            tender.status, tender.deadline, tender.publicationNumber, result.profile.id, before.status, before.deadline,
          );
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

  /** The newest runs, newest first. */
  recentRuns(count: number): RunRecord[] {
    const ids = this.#db.prepare('SELECT id FROM runs ORDER BY started_at DESC LIMIT ?').pluck().all(count) as string[];
    return ids.flatMap((id) => this.getRun(id) ?? []);
  }

  /** The newest run for this profile. */
  lastRun(profileId: string): RunRecord | null {
    const id = this.#db.prepare('SELECT id FROM runs WHERE profile_id = ? ORDER BY started_at DESC LIMIT 1').pluck().get(profileId) as string | undefined;
    return id === undefined ? null : this.getRun(id);
  }

  /** Runs that were completed before this time. Their saved graph state is no longer needed. */
  completedBefore(time: Date): string[] {
    return this.#db
      .prepare(`SELECT id FROM runs WHERE status = 'completed' AND finished_at < ?`)
      .pluck()
      .all(time.toISOString()) as string[];
  }

  /** Runs that ended since this time and have something to tell: a report, or tenders left undecided. Oldest first. */
  runsToReport(time: Date): (RunRecord & { finishedAt: string })[] {
    const ids = this.#db
      .prepare(`SELECT id FROM runs WHERE status = 'completed' AND finished_at >= ? ORDER BY finished_at`)
      .pluck()
      .all(time.toISOString()) as string[];
    return ids.flatMap((id) => {
      const run = this.getRun(id);
      const isWorthTelling = run?.report || run?.metrics?.undecided;
      return isWorthTelling && run.finishedAt ? [{ ...run, finishedAt: run.finishedAt }] : [];
    });
  }

  /** Saves the answer of a person about sending a report. A later answer changes nothing. */
  saveReportAnswer(runId: string, approved: boolean, at: Date): void {
    this.#db
      .prepare('INSERT OR IGNORE INTO report_answers (run_id, approved, answered_at) VALUES (?, ?, ?)')
      .run(runId, approved ? 1 : 0, at.toISOString());
  }

  /** Null while nobody answered. */
  reportAnswer(runId: string): boolean | null {
    const approved = this.#db.prepare('SELECT approved FROM report_answers WHERE run_id = ?').pluck().get(runId);
    return approved === undefined ? null : approved === 1;
  }

  /** The last report for this profile that the person approved for sending, as it was written, and when they did. */
  lastSentReport(profileId: string): { report: string; approvedAt: string } | null {
    const row = this.#db
      .prepare(
        `SELECT r.report, a.answered_at AS approvedAt FROM runs r JOIN report_answers a ON a.run_id = r.id
         WHERE r.profile_id = ? AND a.approved = 1 AND r.report IS NOT NULL ORDER BY a.answered_at DESC LIMIT 1`,
      )
      .get(profileId) as { report: string; approvedAt: string } | undefined;
    return row ?? null;
  }

  /** Saves the start of an event of the trace, and gives its id. */
  startEvent(runId: string, { stepId, kind, name }: Pick<TraceEvent, 'stepId' | 'kind' | 'name'>, at: Date): number {
    const { lastInsertRowid } = this.#db
      .prepare('INSERT INTO run_events (run_id, step_id, kind, name, started_at) VALUES (?, ?, ?, ?, ?)')
      .run(runId, stepId, kind, name, at.toISOString());
    return Number(lastInsertRowid);
  }

  endEvent(id: number, { ms, costUsd, error, data }: Pick<TraceEvent, 'ms' | 'costUsd' | 'error' | 'data'>): void {
    this.#db
      .prepare('UPDATE run_events SET ms = ?, cost_usd = ?, error = ?, data = ? WHERE id = ?')
      .run(ms, costUsd, error, JSON.stringify(data), id);
  }

  /** The trace of a run, in the order things began. Empty for a run from before it was recorded. */
  runEvents(runId: string): TraceEvent[] {
    const rows = this.#db
      .prepare(
        `SELECT id, step_id AS stepId, kind, name, started_at AS startedAt, ms, cost_usd AS costUsd, error, data
         FROM run_events WHERE run_id = ? ORDER BY id`,
      )
      .all(runId) as (Omit<TraceEvent, 'data'> & { data: string })[];
    return rows.map((row) => ({ ...row, data: JSON.parse(row.data) as TraceEvent['data'] }));
  }

  /**
   * Runs with events since this time that were not sent to LangSmith, oldest first. Leaves out a run
   * that is still working. It can already be `completed` while its last events are being saved.
   */
  runsToTrace(time: Date): { run: RunRecord; input: string | null; events: TraceEvent[] }[] {
    const isWorking = this.isRunWorking();
    return this.#db.transaction(() => {
      const rows = this.#db
        .prepare(
          `SELECT r.id, r.input, coalesce(s.last_event_id, 0) AS sent FROM runs r LEFT JOIN sent_traces s ON s.run_id = r.id
           WHERE EXISTS (SELECT 1 FROM run_events e WHERE e.run_id = r.id AND e.id > coalesce(s.last_event_id, 0) AND e.started_at >= ?)
           ORDER BY r.started_at`,
        )
        .all(time.toISOString()) as { id: string; input: string | null; sent: number }[];
      return rows.flatMap(({ id, input, sent }) => {
        const run = this.getRun(id);
        const events = this.runEvents(id).filter((e) => e.id > sent);
        const mayGoOn = isWorking && (run?.status === 'running' || events.some((e) => e.ms === null));
        return run && !mayGoOn ? [{ run, input, events }] : [];
      });
    })();
  }

  setTraceSent(runId: string, lastEventId: number, at: Date): void {
    this.#db
      .prepare(
        `INSERT INTO sent_traces (run_id, last_event_id, sent_at) VALUES (?, ?, ?)
         ON CONFLICT (run_id) DO UPDATE SET last_event_id = excluded.last_event_id, sent_at = excluded.sent_at`,
      )
      .run(runId, lastEventId, at.toISOString());
  }
}
