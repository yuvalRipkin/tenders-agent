import type Database from 'better-sqlite3';
import type { Tender } from '../tender/tender.ts';
import { TENDER_COLUMNS, BIDDABLE } from './tenders.ts';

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
  profileId: string;
  askedAt: string | null;
  approved: boolean | null;
  closedAt: string | null;
}

/** Deadline reminders, and the tenders they can be about. */
export class ReminderStore {
  readonly #db: Database.Database;

  constructor(db: Database.Database) {
    this.#db = db;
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
  isReminded(profileId: string, { publicationNumber, deadline, stage }: Reminder): boolean {
    return (
      this.#db
        .prepare(
          `SELECT 1 FROM reminders r WHERE profile_id = ? AND publication_number = ? AND deadline = ? AND stage = ? AND batch_id >= coalesce(
             (SELECT max(batch_id) FROM reminders WHERE profile_id = r.profile_id AND publication_number = r.publication_number AND sent = 1), 0)`,
        )
        .get(profileId, publicationNumber, deadline, stage) !== undefined
    );
  }

  /** The deadline in the last reminder that was sent about this tender. */
  lastRemindedDeadline(profileId: string, publicationNumber: string): string | null {
    const deadline = this.#db
      .prepare('SELECT deadline FROM reminders WHERE profile_id = ? AND publication_number = ? AND sent = 1 ORDER BY batch_id DESC LIMIT 1')
      .pluck()
      .get(profileId, publicationNumber) as string | undefined;
    return deadline ?? null;
  }

  createReminderBatch(profileId: string, reminders: readonly Reminder[], at: Date): void {
    const save = this.#db.prepare(
      `INSERT OR REPLACE INTO reminders (profile_id, publication_number, deadline, stage, batch_id)
       VALUES (@profileId, @publicationNumber, @deadline, @stage, @batchId)`,
    );
    this.#db
      .transaction(() => {
        const { lastInsertRowid: batchId } = this.#db.prepare('INSERT INTO reminder_batches (profile_id, created_at) VALUES (?, ?)').run(profileId, at.toISOString());
        reminders.forEach((reminder) => save.run({ ...reminder, profileId, batchId }));
      })
      .immediate();
  }

  getReminderBatch(id: number): ReminderBatch | null {
    const row = this.#db
      .prepare('SELECT id, profile_id AS profileId, asked_at AS askedAt, approved, closed_at AS closedAt FROM reminder_batches WHERE id = ?')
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
           WHERE l.profile_id = r.profile_id AND l.publication_number = r.publication_number AND l.deadline = r.deadline AND l.stage = 'last'))`,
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
}
