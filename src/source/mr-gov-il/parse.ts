import { textContent } from 'domutils';
import { findAll, findFirst, parseHtml, textOfFirst } from '../html.ts';
import { UnexpectedPageError } from '../polite-fetcher.ts';
import { parseIsraelDate, parseIsraelDateTime } from '../../israel-time.ts';
import type { Tender, TenderDetails, TenderDocument } from '../../tender/tender.ts';
import { detailUrl, ORIGIN, STATUS_BY_TEXT } from './urls.ts';

export interface SearchPage {
  /** Number of results the site reports for the whole query. */
  total: number;
  /** The free text the site says it searched for. Null when it searched for none. */
  searchedText: string | null;
  /** Number of results on this page, including those we could not read. */
  results: number;
  tenders: Tender[];
  /** What we could not read, so that it is reported instead of silently dropped. */
  problems: string[];
  /** Publication numbers of the results we could not read. Null for one that has no link either. */
  unreadable: (string | null)[];
}

const DEADLINE_LABEL = 'מועד אחרון להגשה';

/** Trims, joins lines, and drops the non-breaking spaces the site puts after labels. */
function clean(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** `מס' פרסום:` is written with either an apostrophe or a geresh. */
function labelKey(text: string): string {
  return clean(text).replace(/['׳’]/g, "'").replace(/:$/, '');
}

function optional<T>(name: string, text: string | undefined, parse: (t: string) => T | null): T | null {
  if (!text) return null;
  const value = parse(text);
  if (value === null) throw new Error(`cannot read ${name}: ${JSON.stringify(text)}`);
  return value;
}

/** The fields that search results and detail pages share. */
function toTender(
  fields: ReadonlyMap<string, string>,
  title: string,
  type: string,
  deadline: string | undefined,
): Tender {
  const required = (label: string): string => {
    const value = fields.get(label);
    if (!value) throw new Error(`missing ${label}`);
    return value;
  };
  if (!title) throw new Error('missing title');
  const publicationNumber = required("מס' פרסום");
  const statusText = required('סטטוס');
  return {
    publicationNumber,
    title,
    type: type || null,
    publisher: required('שם המפרסם'),
    status: STATUS_BY_TEXT[statusText] ?? 'unknown',
    statusText,
    procedureNumber: fields.get("מס' הליך") || null,
    publishedOn: optional('publication date', fields.get('תאריך פרסום'), parseIsraelDate),
    updatedOn: optional('update date', fields.get('תאריך עדכון'), parseIsraelDate),
    deadline: optional('deadline', deadline, parseIsraelDateTime),
    url: detailUrl(publicationNumber),
  };
}

export function parseSearchPage(html: string): SearchPage {
  const page = parseHtml(html);
  const heading = clean(textContent(findAll(page, '.search-results-head-wrapper')));
  const count = /נמצאו\s+([\d,]+)\s+תוצאות/.exec(heading);
  if (!count?.[1]) throw new UnexpectedPageError('No result count on the search page');
  const total = Number(count[1].replaceAll(',', ''));
  const searchedText = /עבור ערך "(.+)"/.exec(heading)?.[1] ?? null;

  const tenders: Tender[] = [];
  const problems: string[] = [];
  const unreadable: SearchPage['unreadable'] = [];
  const results = findAll(page, '.result-container');
  for (const result of results) {
    const link = findFirst(result, 'a[href*="/p/"]');
    const href = link?.attribs['href'] ?? '';
    try {
      const fields = new Map<string, string>();
      // Labels and values are sibling spans, so a value belongs to the label before it.
      let label: string | null = null;
      for (const span of findAll(result, '.details-wrapper span')) {
        const text = clean(textContent(span));
        if (text === '|') continue;
        if (label === null || text.endsWith(':')) {
          label = labelKey(text);
        } else {
          fields.set(label, text);
          label = null;
        }
      }
      const tender = toTender(
        fields,
        clean(link ? textContent(link) : ''),
        clean(textOfFirst(result, '.search-result-sub-head')),
        fields.get(DEADLINE_LABEL),
      );
      if (!href.endsWith(`/p/${tender.publicationNumber}`)) {
        throw new Error(`publication number ${tender.publicationNumber} does not match its link`);
      }
      tenders.push(tender);
      if (!fields.has(DEADLINE_LABEL)) problems.push(`${href}: no deadline field`);
    } catch (error) {
      problems.push(`${href || 'result without a link'}: ${(error as Error).message}`);
      unreadable.push(/\/p\/(\d+)$/.exec(href)?.[1] ?? null);
    }
  }
  return { total, searchedText, results: results.length, tenders, problems, unreadable };
}

/**
 * Reads a tender page. The name of the contact person is on the page and is left out on purpose.
 */
export function parseDetailPage(html: string): TenderDetails {
  const page = parseHtml(html);
  // The page also lists unrelated tenders, so stay inside the main block.
  const main = findFirst(page, '.bid-details-wrapper');
  if (!main) throw new UnexpectedPageError('No tender details on the page');

  const fields = new Map<string, string>();
  for (const item of findAll(main, '.details-head, .details-item-wrapper')) {
    fields.set(labelKey(textOfFirst(item, '.sub-head')), clean(textOfFirst(item, 'h2, span')));
  }

  const problems: string[] = [];
  const documents: TenderDocument[] = [];
  for (const slide of findAll(page, '.related-documents-wrapper-desktop .desktop-slide')) {
    const name = clean(textOfFirst(slide, '.document-head h3'));
    try {
      const href = findFirst(slide, 'a[href]')?.attribs['href'];
      if (!href) throw new Error('no link');
      const url = new URL(href, ORIGIN);
      if (url.origin !== ORIGIN) throw new Error(`link outside ${ORIGIN}`);
      documents.push({
        name,
        description: clean(textOfFirst(slide, '.attachment-description')) || null,
        publishedAt: optional(
          'date',
          clean(textOfFirst(slide, '.document-date')),
          parseIsraelDateTime,
        ),
        url: url.href,
      });
    } catch (error) {
      problems.push(`document ${JSON.stringify(name)}: ${(error as Error).message}`);
    }
  }

  const deadline = findFirst(main, '#lastDate');
  if (!deadline) problems.push('no deadline field');
  return {
    ...toTender(
      fields,
      clean(textOfFirst(page, '.bids-h-wrapper h2')),
      clean(textOfFirst(page, '.bids-h-wrapper .bids-head')),
      clean(deadline ? textContent(deadline) : ''),
    ),
    submissionOpensAt: optional(
      'submission start',
      clean(textOfFirst(main, '#firstSubmittingDate')),
      parseIsraelDateTime,
    ),
    topics: findAll(page, '#subjects .subject-wrapper')
      .map((element) => clean(textContent(element)))
      .filter(Boolean),
    documents,
    problems,
  };
}
