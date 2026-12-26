import type Database from 'better-sqlite3';
import { type BusinessType, BusinessTypeSchema, type ShownToSort, shownToSort, sortingFingerprint } from '../tender/business-type.ts';
import { mayBeOpen } from '../tender/filter.ts';
import type { TenderStore } from './tenders.ts';

/** The types of business of each tender. They belong to the tender and to no profile, so all share them. */
export class TypeStore {
  readonly #db: Database.Database;
  readonly #tenders: TenderStore;

  constructor(db: Database.Database, tenders: TenderStore) {
    this.#db = db;
    this.#tenders = tenders;
  }

  /** Open tenders that were not sorted yet, or that would now be shown differently, newest update first. */
  toSort(now: Date): ShownToSort[] {
    const seen = new Map((this.#db.prepare('SELECT publication_number, seen FROM tender_types').raw().all() as [string, string][]));
    return this.#tenders
      .openTenders()
      .filter((tender) => mayBeOpen(tender, now))
      .map((tender) => shownToSort(tender, this.#tenders.getTenderDetails(tender.publicationNumber)?.topics ?? null))
      .filter((shown) => seen.get(shown.publicationNumber) !== sortingFingerprint(shown));
  }

  save(sorted: readonly { shown: ShownToSort; types: readonly BusinessType[] }[], at: Date): void {
    const save = this.#db.prepare('INSERT OR REPLACE INTO tender_types (publication_number, types, seen, sorted_at) VALUES (?, ?, ?, ?)');
    this.#db
      .transaction(() => {
        for (const { shown, types } of sorted) save.run(shown.publicationNumber, JSON.stringify(types), sortingFingerprint(shown), at.toISOString());
      })
      .immediate();
  }

  /**
   * The types of every sorted tender, by publication number, the main one first. An empty list: the model
   * could not tell. A type that is no longer in the list is left out until the tender is sorted again.
   */
  all(): Map<string, BusinessType[]> {
    const rows = this.#db.prepare('SELECT publication_number, types FROM tender_types').raw().all() as [string, string][];
    return new Map(rows.map(([number, types]) => [
      number,
      (JSON.parse(types) as string[]).flatMap((type) => BusinessTypeSchema.safeParse(type).data ?? []),
    ]));
  }
}
