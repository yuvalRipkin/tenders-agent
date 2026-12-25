/** What the official status text means for someone who may want to bid. */
export type TenderStatus =
  | 'open'
  | 'being_updated'
  | 'upcoming'
  | 'deadline_passed'
  | 'closed'
  | 'cancelled'
  | 'contract_active'
  | 'contract_ended'
  /**
   * The source used a status we do not know, or the tender left the list of open tenders and we
   * did not see why. Never treat it as open.
   */
  | 'unknown';

export interface Tender {
  /** `מס' פרסום`. Identifies the tender across runs. */
  publicationNumber: string;
  title: string;
  /** Kind of procedure as the source writes it, such as `מכרז פומבי` or `RFI`. */
  type: string | null;
  publisher: string;
  status: TenderStatus;
  /** The status exactly as the source writes it. */
  statusText: string;
  /** `מס' הליך`: the publisher's own number. Not unique. */
  procedureNumber: string | null;
  /** Calendar date in Israel, `YYYY-MM-DD`. */
  publishedOn: string | null;
  /** Calendar date in Israel, `YYYY-MM-DD`. */
  updatedOn: string | null;
  /** Last moment to submit, as a UTC instant. Null when the source gives none. */
  deadline: string | null;
  /** The official page. */
  url: string;
}

export interface TenderDocument {
  name: string;
  description: string | null;
  /** UTC instant. */
  publishedAt: string | null;
  url: string;
}

export interface TenderDetails extends Tender {
  /** First moment to submit, as a UTC instant. */
  submissionOpensAt: string | null;
  topics: string[];
  documents: TenderDocument[];
  /** Parts of the page that could not be read. */
  problems: string[];
}

/**
 * Keeps one record per publication number, in order of first appearance.
 * When a tender appears twice, the most recently updated record wins. Update dates have no
 * time, so on a tie the record read later wins.
 */
export function dedupeTenders<T extends Tender>(tenders: Iterable<T>): T[] {
  const byNumber = new Map<string, T>();
  for (const tender of tenders) {
    const kept = byNumber.get(tender.publicationNumber);
    if (!kept || (tender.updatedOn ?? '') >= (kept.updatedOn ?? '')) {
      byNumber.set(tender.publicationNumber, tender);
    }
  }
  return [...byNumber.values()];
}
