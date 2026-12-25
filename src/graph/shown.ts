import { createHash } from 'node:crypto';
import type { Tender, TenderDetails } from '../source/tender.ts';

/** Enough to recognise the work. Some tenders list a new file for every update. */
const MAX_DOCUMENTS = 40;

/** The fields of a tender that `evaluate` shows to a model. */
export const shownToEvaluate = ({ publicationNumber, title, type, publisher }: Tender) => ({
  publicationNumber,
  title,
  type,
  publisher,
});

/** The fields of a tender that `investigate` shows to a model. */
export const shownToInvestigate = (tender: TenderDetails) => ({
  ...shownToEvaluate(tender),
  topics: tender.topics,
  documents: tender.documents.slice(0, MAX_DOCUMENTS).map(({ name, description }) => ({ name, description })),
});

/**
 * Identifies what a model was shown. Saved with each decision, so that a rejected tender is judged
 * again when, and only when, a model would now see something else.
 */
export function fingerprint(shown: ReturnType<typeof shownToEvaluate | typeof shownToInvestigate>): string {
  return createHash('sha256').update(JSON.stringify(shown)).digest('hex').slice(0, 16);
}
