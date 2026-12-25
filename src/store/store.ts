import type Database from 'better-sqlite3';
import { israelDate } from '../israel-time.ts';
import { profileVersion, type Profile } from '../profile.ts';
import { BIDDABLE_STATUSES, isBeforeDeadline, isBiddable, canBid, type RemovalReason } from '../tender/filter.ts';
import type { Decision } from '../tender/judgment.ts';
import { fingerprint, shownToEvaluate, shownToInvestigate } from '../tender/shown.ts';
import type { Tender, TenderDetails, TenderDocument } from '../tender/tender.ts';
import { isRunWorking, isSyncWorking, lockRuns, lockSync } from './run-lock.ts';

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

/** Null for a closer look that did not happen yet. */
export interface LastAsked {
  evaluatedAt: string;
  investigatedAt: string | null;
}

/** A tender that was reported, and what changed since. */
export interface ReportedChange {
  tender: Tender;
  /** What the report said. */
  before: Pick<Tender, 'status' | 'deadline'>;
}

export interface SyncMetrics {
  /** Open tenders the list showed. */
  listed: number;
  /** False when a tender may be missing from what we read, so none was taken off. */
  complete: boolean;
  added: number;
  changed: number;
  /** Tenders that are no longer open. */
  delisted: number;
  pagesRead: number;
  pagesFailed: number;
  /** Pages that wait for the next sync. */
  pagesLeft: number;
  /** Pages that show the list hides a change. See DESIGN.md. */
  hiddenChanges: number;
}

export interface SyncRecord {
  id: number;
  status: RunStatus;
  startedAt: string;
  finishedAt: string | null;
  /** Why nothing was read, or why the site stopped answering before the sync was done. */
  error: string | null;
  metrics: SyncMetrics | null;
}

/** What a run decided about a tender for one profile. */
export interface SavedMatch extends Omit<Decision, 'publicationNumber' | 'seen'> {
  profileId: string;
  decidedAt: string;
  /** What the last report said, or what a rejection was based on. The tender can have changed since. */
  basedOn: Pick<Tender, 'status' | 'deadline'>;
  tender: Tender;
}

/** Feedback of another agent is outside input. Never count it as the opinion of the person. */
export type FeedbackSource = 'person' | 'agent';

export interface Feedback {
  publicationNumber: string;
  profileId: string;
  relevant: boolean;
  note: string | null;
  source: FeedbackSource;
  createdAt: string;
}

/** What the person said about one tender, as an example for judging others. */
export interface Opinion {
  title: string;
  relevant: boolean;
  /** The person's own words. */
  note: string | null;
}

/** `week` comes first, and `last` shortly before the deadline. See `stageOf`. */
export type ReminderStage = 'week' | 'last';

export interface Reminder {
  publicationNumber: string;
  /** The deadline that it is about. A tender with a new deadline gets new reminders. */
  deadline: string;
  stage: ReminderStage;
}

/** A tender that a person knows from a report they approved. */
export interface KnownTender {
  tender: Tender;
  /** False when the report only said that it is worth a check. */
  fits: boolean;
  /** When the person approved the first report that showed it. */
  approvedAt: string;
}

export interface ReminderBatch {
  id: number;
  askedAt: string | null;
  approved: boolean | null;
  closedAt: string | null;
}

/** How the daily work of one day ended. Everything except `ok` needs an alert. */
export type DayResult = 'ok' | 'missed' | 'sync_failed' | 'not_started' | 'run_failed' | 'stopped';

export interface DayCheck {
  /** In UTC, such as 2026-12-26. */
  day: string;
  result: DayResult;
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

interface DailyRun {
  id: string;
  status: RunStatus;
  automatic: number;
  attempts: number;
}

/** The daily run is tried once more by itself. Yuval approved this on 2026-12-25. */
const MAX_ATTEMPTS = 2;

const TENDER_COLUMNS = `t.publication_number AS publicationNumber, t.title, t.type, t.publisher, t.status,
  t.status_text AS statusText, t.procedure_number AS procedureNumber, t.published_on AS publishedOn,
  t.updated_on AS updatedOn, t.deadline, t.url`;
const SYNC_COLUMNS = 'id, status, started_at AS startedAt, finished_at AS finishedAt, error, metrics';
const BIDDABLE = BIDDABLE_STATUSES.map((status) => `'${status}'`).join(', ');

/** Every field the list shows, so that any change in it is noticed. */
const listedFields = (t: Tender): string =>
  JSON.stringify([t.title, t.type, t.publisher, t.statusText, t.procedureNumber, t.publishedOn, t.updatedOn, t.deadline]);

/** The saved copy of the open tenders, and what the agent remembers between runs. */
export class TenderStore {
  readonly #db: Database.Database;

  constructor(db: Database.Database) {
    this.#db = db;
  }

  /** Lets one run at a time work with this database. See `lockRuns`. */
  lockRuns(): () => void {
    return lockRuns(this.#db.name);
  }

  /** Lets one sync at a time work with this database. See `lockSync`. */
  lockSync(): () => void {
    return lockSync(this.#db.name);
  }

  /** True while a process holds the lock. A row that says `running` without it was left by a crash. */
  isRunWorking(): boolean {
    return isRunWorking(this.#db.name);
  }

  isSyncWorking(): boolean {
    return isSyncWorking(this.#db.name);
  }

  startSync(at: Date): number {
    const { lastInsertRowid } = this.#db
      .prepare(`INSERT INTO syncs (status, started_at) VALUES ('running', ?)`)
      .run(at.toISOString());
    return Number(lastInsertRowid);
  }

  finishSync(id: number, result: Pick<SyncRecord, 'error' | 'metrics'> & { status: 'completed' | 'failed' }, at: Date): void {
    this.#db
      .prepare('UPDATE syncs SET status = ?, finished_at = ?, error = ?, metrics = ? WHERE id = ?')
      .run(result.status, at.toISOString(), result.error, result.metrics && JSON.stringify(result.metrics), id);
  }

  getSync(id: number): SyncRecord | null {
    return this.#sync('WHERE id = ?', id);
  }

  /** The last sync that read the list. The saved tenders are as they were then. */
  lastSync(): SyncRecord | null {
    return this.#sync(`WHERE status = 'completed' ORDER BY id DESC LIMIT 1`);
  }

  /** The last sync that ended before this time. */
  lastSyncBefore(time: string): SyncRecord | null {
    return this.#sync(`WHERE status = 'completed' AND finished_at <= ? ORDER BY id DESC LIMIT 1`, time);
  }

  #sync(where: string, ...values: unknown[]): SyncRecord | null {
    const row = this.#db.prepare(`SELECT ${SYNC_COLUMNS} FROM syncs ${where}`).get(...values) as
      | (Omit<SyncRecord, 'metrics'> & { metrics: string | null })
      | undefined;
    return row ? { ...row, metrics: row.metrics ? (JSON.parse(row.metrics) as SyncMetrics) : null } : null;
  }

  /**
   * Saves what the list shows now. A tender that is listed exactly as before keeps the status and
   * dates of its page, which was read after that record. With `whole`, a tender that is missing from it is no longer
   * open, except the `unreadable` ones. Without it nothing is taken off, because the tender may be on
   * a part we did not read.
   */
  saveList(tenders: readonly Tender[], whole: boolean, at: Date, unreadable: readonly string[] = []): Pick<SyncMetrics, 'added' | 'changed' | 'delisted'> {
    const before = this.#db.prepare('SELECT listed, delisted_at FROM tenders WHERE publication_number = ?');
    const save = this.#db.prepare(`
      INSERT INTO tenders (publication_number, title, type, publisher, status, status_text,
        procedure_number, published_on, updated_on, deadline, url, listed, first_seen_at, last_seen_at)
      VALUES (@publicationNumber, @title, @type, @publisher, @status, @statusText,
        @procedureNumber, @publishedOn, @updatedOn, @deadline, @url, @listed, @at, @at)
      ON CONFLICT (publication_number) DO UPDATE SET
        title = excluded.title, type = excluded.type, publisher = excluded.publisher,
        status = excluded.status, status_text = excluded.status_text,
        procedure_number = excluded.procedure_number, published_on = excluded.published_on,
        updated_on = excluded.updated_on, deadline = excluded.deadline, url = excluded.url,
        listed = excluded.listed, delisted_at = NULL, last_seen_at = excluded.last_seen_at`);
    const seenAgain = this.#db.prepare('UPDATE tenders SET last_seen_at = ? WHERE publication_number = ?');
    return this.#db
      .transaction(() => {
        const counts = { added: 0, changed: 0, delisted: 0 };
        for (const tender of tenders) {
          const listed = listedFields(tender);
          const old = before.get(tender.publicationNumber) as { listed: string | null; delisted_at: string | null } | undefined;
          if (old?.listed === listed && !old.delisted_at) {
            seenAgain.run(at.toISOString(), tender.publicationNumber);
            continue;
          }
          counts[old?.listed ? 'changed' : 'added'] += 1;
          save.run({ ...tender, listed, at: at.toISOString() });
        }
        if (whole) {
          // The status text stays the last one we saw. Why the tender left the list is not known.
          counts.delisted = this.#db
            .prepare(
              `UPDATE tenders SET status = 'unknown', delisted_at = @at
               WHERE delisted_at IS NULL
                 AND publication_number NOT IN (SELECT value FROM json_each(@numbers))`,
            )
            .run({ at: at.toISOString(), numbers: JSON.stringify([...tenders.map((t) => t.publicationNumber), ...unreadable]) }).changes;
        }
        return counts;
      })
      .immediate();
  }

  /**
   * Listed tenders that can still be bid on and whose page is not saved, or may have changed since.
   * Pages that failed come last, oldest failure first, so that they cannot keep others from being read.
   *
   * The update date has no time. A page that was read on that date can miss a change made later the
   * same day, so it counts as saved only when it was read on a later day.
   */
  pagesToRead(now: Date): string[] {
    const rows = this.#db
      .prepare(
        `SELECT ${TENDER_COLUMNS}, d.read_at AS readAt, d.listed IS t.listed AS sameList
         FROM tenders t LEFT JOIN tender_details d USING (publication_number)
         WHERE t.delisted_at IS NULL AND t.status IN (${BIDDABLE})
         ORDER BY t.page_failed_at IS NOT NULL, t.page_failed_at, t.updated_on DESC, t.publication_number DESC`,
      )
      .all() as (Tender & { readAt: string | null; sameList: number })[];
    return rows
      .filter((t) => isBeforeDeadline(t, now))
      .filter((t) => !t.readAt || !t.sameList || (t.updatedOn !== null && israelDate(new Date(t.readAt)) <= t.updatedOn))
      .map((t) => t.publicationNumber);
  }

  /**
   * Saves a page. It is newer than the list, so its status and dates count until the list shows a change. The
   * title and the other fields stay as listed, so that two ways to write them are not a change. So do
   * a status or deadline that the page does not show or that we cannot read there.
   */
  savePage(details: TenderDetails, at: Date): void {
    const number = details.publicationNumber;
    this.#db
      .transaction(() => {
        this.#db
          .prepare(
            `UPDATE tenders SET
               status = iif(@status = 'unknown', status, @status),
               status_text = iif(@status = 'unknown', status_text, @statusText),
               updated_on = coalesce(@updatedOn, updated_on), deadline = coalesce(@deadline, deadline),
               page_failed_at = NULL
             WHERE publication_number = @publicationNumber`,
          )
          .run({
            status: details.status,
            statusText: details.statusText,
            updatedOn: details.updatedOn,
            deadline: details.deadline,
            publicationNumber: number,
          });
        this.#db
          .prepare(
            `INSERT OR REPLACE INTO tender_details
               (publication_number, submission_opens_at, topics, documents, problems, listed, read_at)
             VALUES (?, ?, ?, ?, ?, (SELECT listed FROM tenders WHERE publication_number = ?), ?)`,
          )
          .run(
            number,
            details.submissionOpensAt,
            JSON.stringify(details.topics),
            JSON.stringify(details.documents),
            JSON.stringify(details.problems),
            number,
            at.toISOString(),
          );
      })
      .immediate();
  }

  pageFailed(publicationNumber: string, at: Date): void {
    this.#db
      .prepare('UPDATE tenders SET page_failed_at = ? WHERE publication_number = ?')
      .run(at.toISOString(), publicationNumber);
  }

  /**
   * Listed tenders whose status accepts bids, newest update first. A deadline can pass between two
   * syncs, so check it too: see `filterTenders`.
   */
  openTenders(): Tender[] {
    return this.#db
      .prepare(
        `SELECT ${TENDER_COLUMNS} FROM tenders t
         WHERE t.delisted_at IS NULL AND t.status IN (${BIDDABLE})
         ORDER BY t.updated_on DESC, t.publication_number DESC`,
      )
      .all() as Tender[];
  }

  getTender(publicationNumber: string): Tender | null {
    const row = this.#db
      .prepare(`SELECT ${TENDER_COLUMNS} FROM tenders t WHERE t.publication_number = ?`)
      .get(publicationNumber) as Tender | undefined;
    return row ?? null;
  }

  /** Null when the page of the tender was not read yet. */
  getTenderDetails(publicationNumber: string): TenderDetails | null {
    const tender = this.getTender(publicationNumber);
    const page = this.#db
      .prepare(
        `SELECT submission_opens_at AS submissionOpensAt, topics, documents, problems
         FROM tender_details WHERE publication_number = ?`,
      )
      .get(publicationNumber) as Record<'topics' | 'documents' | 'problems', string> & { submissionOpensAt: string | null } | undefined;
    if (!tender || !page) return null;
    return {
      ...tender,
      submissionOpensAt: page.submissionOpensAt,
      topics: JSON.parse(page.topics) as string[],
      documents: JSON.parse(page.documents) as TenderDocument[],
      problems: JSON.parse(page.problems) as string[],
    };
  }

  /**
   * Publication numbers that this profile must not judge again. A tender that was reported stays
   * decided, and `changedSinceReported` finds its changes. A rejection counts while the text of the
   * profile and what the model was shown are unchanged. For a resumed run, it also counts when a
   * later run made it, because that run used the newer text. A tender that the person called not
   * relevant is decided too.
   */
  decidedNumbers(profile: Profile, runId: string | null = null): Set<string> {
    const rows = this.#db
      .prepare(
        `SELECT publication_number AS number, decided_by AS decidedBy, seen,
           verdict <> 'reject' OR decided_at > coalesce((SELECT started_at FROM runs WHERE id = ?), '9') AS final
         FROM matches WHERE profile_id = ? AND (final OR profile_version = ?)`,
      )
      .all(runId, profile.id, profileVersion(profile)) as
      { number: string; decidedBy: Decision['decidedBy']; seen: string; final: number }[];
    const decided = rows.filter((r) => r.final || r.seen === this.#shownNow(r.number, r.decidedBy)).map((r) => r.number);
    const unwanted = [...this.personOpinions(profile.id)].flatMap(([number, relevant]) => (relevant ? [] : [number]));
    return new Set([...decided, ...unwanted]);
  }

  /** When earlier runs asked a model about tenders that are still undecided, so that others get their turn. */
  lastAsked(profileId: string): Map<string, LastAsked> {
    const rows = this.#db
      .prepare(
        `SELECT publication_number AS number, evaluated_at AS evaluatedAt, investigated_at AS investigatedAt
         FROM undecided WHERE profile_id = ?`,
      )
      .all(profileId) as (LastAsked & { number: string })[];
    return new Map(rows.map(({ number, ...asked }) => [number, asked]));
  }

  /** What the model that decided would be shown today. */
  #shownNow(publicationNumber: string, decidedBy: Decision['decidedBy']): string | null {
    if (decidedBy === 'evaluate') {
      const tender = this.getTender(publicationNumber);
      return tender && fingerprint(shownToEvaluate(tender));
    }
    const details = this.getTenderDetails(publicationNumber);
    return details && fingerprint(shownToInvestigate(details));
  }

  /**
   * Tenders that were reported to this profile and have a new deadline, or opened or closed since,
   * also when the new deadline has already passed.
   * A tender that left the list after its deadline is not a change.
   *
   * The opinion of the person comes before the verdict: a tender they called relevant is followed also
   * when the model rejected it, and one they called not relevant is not.
   */
  changedSinceReported(profile: Profile, now: Date): ReportedChange[] {
    const rows = this.#db
      .prepare(
        `SELECT ${TENDER_COLUMNS}, m.verdict, m.status AS statusBefore, m.deadline AS deadlineBefore
         FROM matches m JOIN tenders t USING (publication_number)
         WHERE m.profile_id = ?
         ORDER BY t.publication_number`,
      )
      .all(profile.id) as (Tender & { verdict: Decision['verdict']; statusBefore: Tender['status']; deadlineBefore: string | null })[];
    const opinions = this.personOpinions(profile.id);
    return rows.flatMap(({ verdict, statusBefore, deadlineBefore, ...tender }) => {
      if (!(opinions.get(tender.publicationNumber) ?? verdict !== 'reject')) return [];
      const before = { status: statusBefore, deadline: deadlineBefore };
      const changed = canBid(tender, now)
        ? !isBiddable(before) || tender.deadline !== before.deadline
        : canBid(before, now);
      return changed ? [{ tender, before }] : [];
    });
  }

  /** Runs that were completed before this time. Their saved graph state is no longer needed. */
  completedBefore(time: Date): string[] {
    return this.#db
      .prepare(`SELECT id FROM runs WHERE status = 'completed' AND finished_at < ?`)
      .pluck()
      .all(time.toISOString()) as string[];
  }

  /** `input` is what the run needs to start over, as JSON. */
  startRun(id: string, profileId: string, at: Date, { automatic = false, input = null }: { automatic?: boolean; input?: string | null } = {}): void {
    this.#db
      .prepare(`INSERT INTO runs (id, profile_id, status, started_at, automatic, input) VALUES (?, ?, 'running', ?, ?, ?)`)
      .run(id, profileId, at.toISOString(), automatic ? 1 : 0, input);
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
        .get(day.toISOString().slice(0, 10)) !== undefined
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
      .all(this.syncedOn(day), day.toISOString().slice(0, 10)) as DailyRun[];
  }

  /** When the first sync of this day in UTC that read the list ended. Null when there was none. */
  syncedOn(day: Date): string | null {
    const finishedAt = this.#db
      .prepare(`SELECT min(finished_at) FROM syncs WHERE status = 'completed' AND substr(started_at, 1, 10) = ?`)
      .pluck()
      .get(day.toISOString().slice(0, 10)) as string | null;
    return finishedAt;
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

  /**
   * Tenders of this profile that can still be bid on, from reports that a person approved. Leaves out
   * a tender that the person called not relevant. The opinion of another agent does not count. A
   * deadline can have passed since the last sync, so check it too.
   */
  knownTenders(profileId: string): KnownTender[] {
    const rows = this.#db
      .prepare(
        `SELECT ${TENDER_COLUMNS}, m.verdict = 'match' AS fits, (
           SELECT min(a.answered_at) FROM report_answers a
           WHERE a.approved = 1 AND (a.run_id = m.run_id OR a.run_id IN (
             SELECT u.run_id FROM report_updates u JOIN runs r ON r.id = u.run_id
             WHERE u.publication_number = m.publication_number AND r.profile_id = m.profile_id))
         ) AS approvedAt
         FROM matches m JOIN tenders t USING (publication_number)
         WHERE m.profile_id = ? AND m.verdict <> 'reject' AND t.status IN (${BIDDABLE}) AND approvedAt IS NOT NULL
           AND coalesce((SELECT f.relevant FROM feedback f
             WHERE f.publication_number = m.publication_number AND f.profile_id = m.profile_id AND f.source = 'person'
             ORDER BY f.id DESC LIMIT 1), 1) = 1
         ORDER BY t.deadline, t.publication_number`,
      )
      .all(profileId) as (Tender & { fits: number; approvedAt: string })[];
    return rows.map(({ fits, approvedAt, ...tender }) => ({ tender, fits: fits === 1, approvedAt }));
  }

  /**
   * False again when a later reminder was about another deadline, because the person would go by that
   * one after the deadline moved back.
   */
  isReminded({ publicationNumber, deadline, stage }: Reminder): boolean {
    return (
      this.#db
        .prepare(
          `SELECT 1 FROM reminders r WHERE publication_number = ? AND deadline = ? AND stage = ? AND batch_id >= coalesce(
             (SELECT max(batch_id) FROM reminders WHERE publication_number = r.publication_number AND sent = 1), 0)`,
        )
        .get(publicationNumber, deadline, stage) !== undefined
    );
  }

  /** The deadline in the last reminder that was sent about this tender. */
  lastRemindedDeadline(publicationNumber: string): string | null {
    const deadline = this.#db
      .prepare('SELECT deadline FROM reminders WHERE publication_number = ? AND sent = 1 ORDER BY batch_id DESC LIMIT 1')
      .pluck()
      .get(publicationNumber) as string | undefined;
    return deadline ?? null;
  }

  createReminderBatch(reminders: readonly Reminder[], at: Date): void {
    const save = this.#db.prepare(
      `INSERT OR REPLACE INTO reminders (publication_number, deadline, stage, batch_id)
       VALUES (@publicationNumber, @deadline, @stage, @batchId)`,
    );
    this.#db
      .transaction(() => {
        const { lastInsertRowid: batchId } = this.#db.prepare('INSERT INTO reminder_batches (created_at) VALUES (?)').run(at.toISOString());
        reminders.forEach((reminder) => save.run({ ...reminder, batchId }));
      })
      .immediate();
  }

  getReminderBatch(id: number): ReminderBatch | null {
    const row = this.#db
      .prepare('SELECT id, asked_at AS askedAt, approved, closed_at AS closedAt FROM reminder_batches WHERE id = ?')
      .get(id) as (Omit<ReminderBatch, 'approved'> & { approved: number | null }) | undefined;
    return row ? { ...row, approved: row.approved === null ? null : row.approved === 1 } : null;
  }

  /** Batches that were not sent or declined, oldest first. */
  openReminderBatches(): ReminderBatch[] {
    const ids = this.#db.prepare('SELECT id FROM reminder_batches WHERE closed_at IS NULL ORDER BY id').pluck().all() as number[];
    return ids.flatMap((id) => this.getReminderBatch(id) ?? []);
  }

  /** Without those that a later stage replaced, so that a late answer does not send the same twice. */
  batchReminders(id: number): Reminder[] {
    return this.#db
      .prepare(
        `SELECT publication_number AS publicationNumber, deadline, stage FROM reminders r
         WHERE batch_id = ? AND (stage = 'last' OR NOT EXISTS (
           SELECT 1 FROM reminders l
           WHERE l.publication_number = r.publication_number AND l.deadline = r.deadline AND l.stage = 'last'))`,
      )
      .all(id) as Reminder[];
  }

  reminderBatchAsked(id: number, at: Date): void {
    this.#db.prepare('UPDATE reminder_batches SET asked_at = ? WHERE id = ?').run(at.toISOString(), id);
  }

  /** False when it was answered or sent before. A later answer changes nothing. */
  answerReminderBatch(id: number, approved: boolean, at: Date): boolean {
    const { changes } = this.#db
      .prepare(
        `UPDATE reminder_batches SET approved = @approved, closed_at = iif(@approved, NULL, @at)
         WHERE id = @id AND approved IS NULL AND closed_at IS NULL`,
      )
      .run({ id, approved: approved ? 1 : 0, at: at.toISOString() });
    return changes === 1;
  }

  /**
   * `sent` holds the publication numbers of the message. The others are forgotten, so that a tender
   * that is open again later still gets its reminder.
   */
  closeReminderBatch(id: number, sent: readonly string[], at: Date): void {
    this.#db
      .transaction(() => {
        const numbers = JSON.stringify(sent);
        this.#db.prepare('UPDATE reminder_batches SET closed_at = ? WHERE id = ?').run(at.toISOString(), id);
        this.#db
          .prepare('DELETE FROM reminders WHERE batch_id = ? AND publication_number NOT IN (SELECT value FROM json_each(?))')
          .run(id, numbers);
        this.#db.prepare('UPDATE reminders SET sent = 1 WHERE batch_id = ?').run(id);
      })
      .immediate();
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

  /** The saved decisions of all profiles, or those about one tender. The best score comes first. */
  listMatches(publicationNumber: string | null = null): SavedMatch[] {
    const rows = this.#db
      .prepare(
        `SELECT ${TENDER_COLUMNS}, m.profile_id AS profileId, m.verdict, m.score, m.confidence, m.reason,
           m.decided_by AS decidedBy, m.decided_at AS decidedAt, m.status AS statusBefore, m.deadline AS deadlineBefore
         FROM matches m JOIN tenders t USING (publication_number)
         WHERE @number IS NULL OR m.publication_number = @number
         ORDER BY m.score DESC, t.publication_number DESC, m.profile_id`,
      )
      .all({ number: publicationNumber }) as
      (Tender & Omit<SavedMatch, 'basedOn' | 'tender'> & { statusBefore: Tender['status']; deadlineBefore: string | null })[];
    return rows.map(({ profileId, verdict, score, confidence, reason, decidedBy, decidedAt, statusBefore, deadlineBefore, ...tender }) => ({
      profileId, verdict, score, confidence, reason, decidedBy, decidedAt,
      basedOn: { status: statusBefore, deadline: deadlineBefore },
      tender,
    }));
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

  /** An agent has one opinion per tender and profile: a new one replaces it. */
  addFeedback(feedback: Omit<Feedback, 'createdAt'>, at: Date): void {
    this.#db
      .prepare(
        `INSERT INTO feedback (publication_number, profile_id, relevant, note, source, created_at)
         VALUES (@publicationNumber, @profileId, @relevant, @note, @source, @at)
         ON CONFLICT (publication_number, profile_id) WHERE source = 'agent' DO UPDATE SET
           relevant = excluded.relevant, note = excluded.note, created_at = excluded.created_at`,
      )
      .run({ ...feedback, relevant: feedback.relevant ? 1 : 0, at: at.toISOString() });
  }

  /** Saves what the person said. The latest opinion about a tender counts. */
  addPersonOpinion(opinion: Pick<Feedback, 'publicationNumber' | 'profileId' | 'relevant' | 'note'>, at: Date): void {
    this.#db
      .transaction(() => {
        this.addFeedback({ ...opinion, source: 'person' }, at);
        if (!opinion.relevant) return;
        // From now on it is followed like a reported one, so changes count from what the person sees now.
        this.#db
          .prepare(
            `UPDATE matches SET (status, deadline) =
               (SELECT t.status, t.deadline FROM tenders t WHERE t.publication_number = matches.publication_number)
             WHERE publication_number = ? AND profile_id = ? AND verdict = 'reject'`,
          )
          .run(opinion.publicationNumber, opinion.profileId);
      })
      .immediate();
  }

  /** The latest opinion of the person about each tender. Never includes the feedback of another agent. */
  personOpinions(profileId: string): Map<string, boolean> {
    const rows = this.#db
      .prepare(
        `SELECT publication_number AS number, relevant FROM feedback
         WHERE profile_id = ? AND source = 'person' ORDER BY id`,
      )
      .all(profileId) as { number: string; relevant: number }[];
    return new Map(rows.map((r) => [r.number, r.relevant === 1]));
  }

  /** The newest opinions of the person, one for each tender, newest first. */
  recentOpinions(profileId: string, count: number): Opinion[] {
    const rows = this.#db
      .prepare(
        `SELECT t.title, f.relevant, f.note FROM feedback f JOIN tenders t USING (publication_number)
         WHERE f.id IN (SELECT max(id) FROM feedback WHERE profile_id = ? AND source = 'person' GROUP BY publication_number)
         ORDER BY f.id DESC LIMIT ?`,
      )
      .all(profileId, count) as (Omit<Opinion, 'relevant'> & { relevant: number })[];
    return rows.map((r) => ({ ...r, relevant: r.relevant === 1 }));
  }

  /** The last report for this profile that the person approved for sending, as it was written. */
  lastSentReport(profileId: string): string | null {
    const report = this.#db
      .prepare(
        `SELECT r.report FROM runs r JOIN report_answers a ON a.run_id = r.id
         WHERE r.profile_id = ? AND a.approved = 1 AND r.report IS NOT NULL ORDER BY a.answered_at DESC LIMIT 1`,
      )
      .pluck()
      .get(profileId) as string | undefined;
    return report ?? null;
  }

  /** Oldest first. */
  listFeedback(profileId: string): Feedback[] {
    const rows = this.#db
      .prepare(
        `SELECT publication_number AS publicationNumber, profile_id AS profileId, relevant, note,
           source, created_at AS createdAt
         FROM feedback WHERE profile_id = ? ORDER BY id`,
      )
      .all(profileId) as (Omit<Feedback, 'relevant'> & { relevant: number })[];
    return rows.map((row) => ({ ...row, relevant: row.relevant === 1 }));
  }
}
