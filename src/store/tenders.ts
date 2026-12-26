import type Database from 'better-sqlite3';
import { isSyncWorking, lockSync } from './run-lock.ts';
import { israelDate } from '../israel-time.ts';
import { BIDDABLE_STATUSES, isBeforeDeadline } from '../tender/filter.ts';
import type { Tender, TenderDetails, TenderDocument } from '../tender/tender.ts';
import type { RunStatus } from './runs.ts';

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

export const TENDER_COLUMNS = `t.publication_number AS publicationNumber, t.title, t.type, t.publisher, t.status,
  t.status_text AS statusText, t.procedure_number AS procedureNumber, t.published_on AS publishedOn,
  t.updated_on AS updatedOn, t.deadline, t.url`;

const SYNC_COLUMNS = 'id, status, started_at AS startedAt, finished_at AS finishedAt, error, metrics';

export const BIDDABLE = BIDDABLE_STATUSES.map((status) => `'${status}'`).join(', ');

/** Every field the list shows, so that any change in it is noticed. */
const listedFields = (t: Tender): string =>
  JSON.stringify([t.title, t.type, t.publisher, t.statusText, t.procedureNumber, t.publishedOn, t.updatedOn, t.deadline]);

/** The saved copy of the open tenders, and the syncs that brought it up to date. */
export class TenderStore {
  readonly #db: Database.Database;

  constructor(db: Database.Database) {
    this.#db = db;
  }

  /** Lets one sync at a time work with this database. See `lockSync`. */
  lockSync(): () => void {
    return lockSync(this.#db.name);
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
               page_failed_at = NULL, page_first_failed_at = NULL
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
      .prepare(
        `UPDATE tenders SET page_failed_at = @at, page_first_failed_at = coalesce(page_first_failed_at, @at)
         WHERE publication_number = @publicationNumber`,
      )
      .run({ at: at.toISOString(), publicationNumber });
  }

  /** Whether the page of a tender was never read, and failed on more than one day. */
  isPageMissing(publicationNumber: string): boolean {
    return this.#db
      .prepare(
        `SELECT 1 FROM tenders WHERE publication_number = ? AND date(page_failed_at) > date(page_first_failed_at)
           AND publication_number NOT IN (SELECT publication_number FROM tender_details)`,
      )
      .get(publicationNumber) !== undefined;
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
}
