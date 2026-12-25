import * as cheerio from 'cheerio';
import { UnexpectedPageError } from '../polite-fetcher.ts';
import { parseIsraelDate, parseIsraelDateTime } from '../israel-time.ts';
import type { Tender, TenderDetails, TenderDocument } from '../tender.ts';
import { detailUrl, ORIGIN, STATUS_BY_TEXT } from './urls.ts';

export interface SearchPage {
  /** Number of results the site reports for the whole query. */
  total: number;
  /** Number of results on this page, including those we could not read. */
  results: number;
  tenders: Tender[];
  /** What we could not read, so that it is reported instead of silently dropped. */
  problems: string[];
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
  const $ = cheerio.load(html);
  const count = /נמצאו\s+([\d,]+)\s+תוצאות/.exec($('.search-results-head-wrapper').text());
  if (!count?.[1]) throw new UnexpectedPageError('No result count on the search page');
  const total = Number(count[1].replaceAll(',', ''));

  const tenders: Tender[] = [];
  const problems: string[] = [];
  const results = $('.result-container');
  results.each((_, element) => {
    const result = $(element);
    const link = result.find('a[href*="/p/"]').first();
    const href = link.attr('href') ?? '';
    try {
      const fields = new Map<string, string>();
      // Labels and values are sibling spans, so a value belongs to the label before it.
      let label: string | null = null;
      result.find('.details-wrapper span').each((_, span) => {
        const text = clean($(span).text());
        if (text === '|') return;
        if (label === null || text.endsWith(':')) {
          label = labelKey(text);
        } else {
          fields.set(label, text);
          label = null;
        }
      });
      const tender = toTender(
        fields,
        clean(link.text()),
        clean(result.find('.search-result-sub-head').first().text()),
        fields.get(DEADLINE_LABEL),
      );
      if (!href.endsWith(`/p/${tender.publicationNumber}`)) {
        throw new Error(`publication number ${tender.publicationNumber} does not match its link`);
      }
      tenders.push(tender);
      if (!fields.has(DEADLINE_LABEL)) problems.push(`${href}: no deadline field`);
    } catch (error) {
      problems.push(`${href || 'result without a link'}: ${(error as Error).message}`);
    }
  });
  return { total, results: results.length, tenders, problems };
}

/**
 * Reads a tender page. The name of the contact person is on the page and is left out on purpose.
 */
export function parseDetailPage(html: string): TenderDetails {
  const $ = cheerio.load(html);
  // The page also lists unrelated tenders, so stay inside the main block.
  const main = $('.bid-details-wrapper').first();
  if (main.length === 0) throw new UnexpectedPageError('No tender details on the page');

  const fields = new Map<string, string>();
  main.find('.details-head, .details-item-wrapper').each((_, element) => {
    const item = $(element);
    const value = item.find('h2, span').first().text();
    fields.set(labelKey(item.find('.sub-head').first().text()), clean(value));
  });

  const problems: string[] = [];
  const documents: TenderDocument[] = [];
  $('.related-documents-wrapper-desktop .desktop-slide').each((_, element) => {
    const slide = $(element);
    const name = clean(slide.find('.document-head h3').first().text());
    try {
      const href = slide.find('a[href]').first().attr('href');
      if (!href) throw new Error('no link');
      const url = new URL(href, ORIGIN);
      if (url.origin !== ORIGIN) throw new Error(`link outside ${ORIGIN}`);
      documents.push({
        name,
        description: clean(slide.find('.attachment-description').first().text()) || null,
        publishedAt: optional(
          'date',
          clean(slide.find('.document-date').first().text()),
          parseIsraelDateTime,
        ),
        url: url.href,
      });
    } catch (error) {
      problems.push(`document ${JSON.stringify(name)}: ${(error as Error).message}`);
    }
  });

  const deadline = main.find('#lastDate');
  if (deadline.length === 0) problems.push('no deadline field');
  return {
    ...toTender(
      fields,
      clean($('.bids-h-wrapper h2').first().text()),
      clean($('.bids-h-wrapper .bids-head').first().text()),
      clean(deadline.text()),
    ),
    submissionOpensAt: optional(
      'submission start',
      clean(main.find('#firstSubmittingDate').text()),
      parseIsraelDateTime,
    ),
    topics: $('#subjects .subject-wrapper')
      .toArray()
      .map((element) => clean($(element).text()))
      .filter(Boolean),
    documents,
    problems,
  };
}
