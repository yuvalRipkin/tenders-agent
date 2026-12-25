import type Database from 'better-sqlite3';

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

/** What the person and other agents said about tenders. */
export class FeedbackStore {
  readonly #db: Database.Database;

  constructor(db: Database.Database) {
    this.#db = db;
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
