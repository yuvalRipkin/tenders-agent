import type Database from 'better-sqlite3';
import { CardSchema, DatesAndPapersSchema, type Card, type DatesAndPapers } from '../tender/card.ts';

export type TriageRequestKind = 'card' | 'question' | 'dates_and_papers';

export interface TriageRequest {
  publicationNumber: string;
  kind: TriageRequestKind;
  /** Whose facts a card compares with. Null for the others. */
  companyId: string | null;
  question: string | null;
}

/** What was asked about the documents of tenders, what came back, and what it cost. */
export class TriageStore {
  readonly #db: Database.Database;

  constructor(db: Database.Database) {
    this.#db = db;
  }

  /** `maxCostUsd` counts as the cost until the request ends. */
  start(request: TriageRequest, maxCostUsd: number, at: Date): number {
    const { lastInsertRowid } = this.#db
      .prepare(
        `INSERT INTO triage_requests (publication_number, kind, company_id, question, cost_usd, started_at)
         VALUES (@publicationNumber, @kind, @companyId, @question, @maxCostUsd, @at)`,
      )
      .run({ ...request, maxCostUsd, at: at.toISOString() });
    return Number(lastInsertRowid);
  }

  finish(id: number, { result, error, costUsd }: { result: object | null; error: string | null; costUsd: number }, at: Date): void {
    this.#db
      .prepare('UPDATE triage_requests SET result = ?, error = ?, cost_usd = ?, finished_at = ? WHERE id = ?')
      .run(result && JSON.stringify(result), error, costUsd, at.toISOString(), id);
  }

  /** The newest card of a tender for a company. */
  lastCard(publicationNumber: string, companyId: string): { card: Card; finishedAt: string } | null {
    const row = this.#db
      .prepare(
        `SELECT result, finished_at AS finishedAt FROM triage_requests
         WHERE publication_number = ? AND company_id = ? AND kind = 'card' AND result IS NOT NULL
         ORDER BY id DESC LIMIT 1`,
      )
      .get(publicationNumber, companyId) as { result: string; finishedAt: string } | undefined;
    return row ? { card: CardSchema.parse(JSON.parse(row.result)), finishedAt: row.finishedAt } : null;
  }

  /** The newest list of a tender. It is about no company. */
  lastDatesAndPapers(publicationNumber: string): { list: DatesAndPapers; finishedAt: string } | null {
    const row = this.#db
      .prepare(
        `SELECT result, finished_at AS finishedAt FROM triage_requests
         WHERE publication_number = ? AND kind = 'dates_and_papers' AND result IS NOT NULL
         ORDER BY id DESC LIMIT 1`,
      )
      .get(publicationNumber) as { result: string; finishedAt: string } | undefined;
    return row ? { list: DatesAndPapersSchema.parse(JSON.parse(row.result)), finishedAt: row.finishedAt } : null;
  }

  /** The tenders with a card for a company, or with dates and papers. The newest first. */
  tendersWithResult(companyId: string): string[] {
    return this.#db
      .prepare(
        `SELECT publication_number FROM triage_requests
         WHERE result IS NOT NULL AND (kind = 'dates_and_papers' OR (kind = 'card' AND company_id = ?))
         GROUP BY publication_number ORDER BY max(id) DESC`,
      )
      .pluck()
      .all(companyId) as string[];
  }

  /** Includes requests that did not end, at their highest cost. */
  spentSince(time: Date): number {
    const row = this.#db.prepare('SELECT total(cost_usd) AS usd FROM triage_requests WHERE started_at >= ?').get(time.toISOString());
    return (row as { usd: number }).usd;
  }
}
