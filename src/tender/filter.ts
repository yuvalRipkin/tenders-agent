import type { Tender, TenderStatus } from './tender.ts';

/** The statuses in which a bid can still be submitted. */
export const BIDDABLE_STATUSES = ['open', 'being_updated'] as const satisfies readonly TenderStatus[];

export type RemovalReason =
  | 'not_open'
  | 'no_deadline'
  | 'deadline_passed'
  | 'already_decided'
  | 'excluded';

export interface FilterRules {
  now: Date;
  /** Words or phrases that rule a tender out when its title contains them. */
  exclusions: readonly string[];
  /** Publication numbers that an earlier run already decided on. */
  decided: ReadonlySet<string>;
}

export interface FilterResult {
  kept: Tender[];
  removed: Partial<Record<RemovalReason, number>>;
  /** The publication numbers behind `removed`, for the trace. */
  removedNumbers: Partial<Record<RemovalReason, string[]>>;
}

/**
 * Decides in code which tenders a model may see. Page text cannot argue with these checks.
 * Expects one record per publication number (see `dedupeTenders`).
 */
export function filterTenders(tenders: readonly Tender[], rules: FilterRules): FilterResult {
  const exclusions = rules.exclusions.map(normalize).filter(Boolean);
  const kept: Tender[] = [];
  const removed: FilterResult['removed'] = {};
  const removedNumbers: FilterResult['removedNumbers'] = {};
  for (const tender of tenders) {
    const reason = removalReason(tender, { ...rules, exclusions });
    if (reason) {
      removed[reason] = (removed[reason] ?? 0) + 1;
      (removedNumbers[reason] ??= []).push(tender.publicationNumber);
    } else kept.push(tender);
  }
  return { kept, removed, removedNumbers };
}

function removalReason(tender: Tender, rules: FilterRules): RemovalReason | null {
  if (!isBiddable(tender)) return 'not_open';
  if (tender.deadline === null) return 'no_deadline';
  if (!isBeforeDeadline(tender, rules.now)) return 'deadline_passed';
  if (rules.decided.has(tender.publicationNumber)) return 'already_decided';
  const title = normalize(tender.title);
  if (rules.exclusions.some((phrase) => title.includes(phrase))) return 'excluded';
  return null;
}

export function isBiddable(tender: Pick<Tender, 'status'>): boolean {
  return BIDDABLE_STATUSES.some((status) => status === tender.status);
}

/** False for a missing or unreadable deadline. */
export function isBeforeDeadline(tender: Pick<Tender, 'deadline'>, now: Date): boolean {
  return tender.deadline !== null && Date.parse(tender.deadline) > now.getTime();
}

/** A bid can still be submitted now. */
export const canBid = (tender: Pick<Tender, 'status' | 'deadline'>, now: Date) => isBiddable(tender) && isBeforeDeadline(tender, now);

/** Like `canBid`, but a tender whose deadline is not known counts too. For showing tenders to a person. */
export const mayBeOpen = (tender: Pick<Tender, 'status' | 'deadline'>, now: Date) =>
  isBiddable(tender) && (tender.deadline === null || isBeforeDeadline(tender, now));

/** Hebrew text writes the same quotation mark and hyphen in several ways. */
function normalize(text: string): string {
  return text
    .toLowerCase()
    // Invisible marks that set the text direction.
    .replace(/[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[׳‘’]/g, "'")
    .replace(/[״“”„]|''/g, '"')
    .replace(/[־‐‑–]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}
