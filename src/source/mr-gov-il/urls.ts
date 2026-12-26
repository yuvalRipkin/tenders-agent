import type { TenderStatus } from '../../tender/tender.ts';

export const ORIGIN = 'https://mr.gov.il';
const STORE = `${ORIGIN}/ilgstorefront/he`;

export const RESULTS_PER_PAGE = 20;

export const STATUS_BY_TEXT: Readonly<Record<string, TenderStatus>> = {
  'חדש': 'open',
  'פורסם': 'open',
  'Published': 'open',
  'עודכן': 'open',
  'בעדכון': 'being_updated',
  'עתידי': 'upcoming',
  'חלף מועד הגשה': 'deadline_passed',
  'סגור': 'closed',
  'מבוטל': 'cancelled',
  'התקשרות בתוקף': 'contract_active',
  'התקשרות הסתיימה': 'contract_ended',
};

export interface SearchQuery {
  /** Free text, matched as whole words. Empty or missing means every tender. */
  text?: string;
  /** Statuses to include. Missing means every status that is not archived. */
  statuses?: readonly TenderStatus[];
}

/**
 * Address of one page of tender results, most recently updated first.
 *
 * The site packs sort order and filters into `q` as `:sort:key:value:key:value`, and encodes
 * each filter value once more inside it. Free text goes in `text`: the site ignores it in `q`.
 */
export function searchUrl(query: SearchQuery = {}, page = 0): string {
  // A colon separates filters on this site, so it must not reach it as part of the text.
  const text = (query.text ?? '').replace(/[:\s]+/g, ' ').trim();
  const statusTexts = Object.entries(STATUS_BY_TEXT)
    .filter(([, status]) => query.statuses?.includes(status))
    .map(([statusText]) => statusText);
  if (query.statuses && statusTexts.length === 0) {
    throw new Error(`No status on mr.gov.il matches: ${query.statuses.join(', ') || '(empty list)'}`);
  }
  const filters = statusTexts.map(
    (value) => `:status:${encodeURIComponent(value).replaceAll('%20', '+')}`,
  );

  const url = new URL(`${STORE}/search/`);
  url.searchParams.set('q', `:updateDate:archive:false${filters.join('')}`);
  url.searchParams.set('text', text);
  url.searchParams.set('s', 'TENDER');
  if (page > 0) url.searchParams.set('page', String(page));
  return url.href;
}

export function detailUrl(publicationNumber: string): string {
  if (!/^\d+$/.test(publicationNumber)) {
    throw new Error(`Not a publication number: ${JSON.stringify(publicationNumber)}`);
  }
  return `${STORE}/p/${publicationNumber}`;
}
