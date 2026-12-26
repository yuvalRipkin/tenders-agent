import { errorText } from '../../log.ts';
import { dedupeTenders, type Tender, type TenderDetails } from '../../tender/tender.ts';
import { isSourceFailure, UnexpectedPageError, type PoliteFetcher } from '../polite-fetcher.ts';
import { parseDetailPage, parseSearchPage } from './parse.ts';
import { detailUrl, RESULTS_PER_PAGE, searchUrl, type SearchQuery } from './urls.ts';

export interface SearchOptions extends SearchQuery {
  /** Pages of 20 results. Each page costs a request and 10 seconds. */
  maxPages?: number;
}

export interface SearchResult {
  /** One record per publication number, most recently updated first. */
  tenders: Tender[];
  /** Number of results the site reports for the query. */
  total: number;
  pagesRead: number;
  /**
   * False when we saw fewer results than the site reports, or when the list moved while we read
   * it, because a tender that moved to a page we already read is missed. The list moved when the
   * total changed or the same tender appeared twice.
   */
  complete: boolean;
  /**
   * Why the source stopped answering after some pages were read. Then this result holds those
   * pages. A failure on the first page throws instead.
   */
  failure: string | null;
  duplicatesRemoved: number;
  /** What could not be read, and results that did not match the query. */
  problems: string[];
  /** See `SearchPage`. */
  unreadable: (string | null)[];
}

export class MrGovIlSource {
  readonly #fetcher: PoliteFetcher;

  constructor(fetcher: PoliteFetcher) {
    this.#fetcher = fetcher;
  }

  async searchTenders(options: SearchOptions = {}): Promise<SearchResult> {
    const { maxPages = 5, ...query } = options;
    if (!Number.isInteger(maxPages) || maxPages < 1) throw new Error('maxPages must be 1 or more');

    const found: Tender[] = [];
    const problems: string[] = [];
    const unreadable: SearchResult['unreadable'] = [];
    const totals = new Set<number>();
    let firstPage = '';
    let pagesRead = 0;
    let resultsRead = 0;
    let ended = false;
    let failure: string | null = null;
    while (pagesRead < maxPages && !ended) {
      // Always fresh: saved pages from an earlier hour would not line up with new ones.
      const request = this.#fetcher.get(
        searchUrl(query, pagesRead),
        (html) => {
          const parsed = parseSearchPage(html);
          // Otherwise a search that the site ignored would look like one that found every tender.
          if (query.text?.trim() && parsed.searchedText === null) {
            throw new UnexpectedPageError('The site ignored the search text and listed every tender');
          }
          const numbers = parsed.tenders.map((t) => t.publicationNumber).join();
          if (pagesRead === 0) {
            firstPage = numbers;
            if (parsed.total > 0 && parsed.results === 0) {
              throw new UnexpectedPageError(`No results on the page, but the site reports ${parsed.total}`);
            }
          } else if (numbers && numbers === firstPage) {
            throw new UnexpectedPageError('The site ignored the page number and sent the first page again');
          }
          // One bad result is reported. A page of them means that the layout changed.
          if (parsed.tenders.length === 0 && parsed.results > 1) {
            throw new UnexpectedPageError(`No result on the page can be read: ${parsed.problems[0]}`);
          }
          return parsed;
        },
        { fresh: true },
      );
      let page;
      try {
        page = await request;
      } catch (error) {
        if (pagesRead === 0 || !isSourceFailure(error)) throw error;
        failure = errorText(error);
        break;
      }
      pagesRead += 1;
      totals.add(page.total);
      found.push(...page.tenders);
      problems.push(...page.problems);
      unreadable.push(...page.unreadable);
      resultsRead += page.results;
      ended = page.results === 0 || pagesRead * RESULTS_PER_PAGE >= page.total;
    }

    const total = [...totals].at(-1) ?? 0;
    const unique = dedupeTenders(found);
    const duplicatesRemoved = found.length - unique.length;
    // Check the status here too, instead of trusting the filter of the site.
    const { statuses } = query;
    const tenders = statuses ? unique.filter((t) => statuses.includes(t.status)) : unique;
    if (tenders.length < unique.length) {
      problems.push(`${unique.length - tenders.length} results had a status that was not asked for`);
    }
    return {
      tenders,
      total,
      pagesRead,
      complete: failure === null && resultsRead === total && totals.size === 1 && duplicatesRemoved === 0,
      failure,
      duplicatesRemoved,
      problems,
      unreadable,
    };
  }

  /** `fresh` asks the site also when the page was read in the last hours. */
  async getTenderDetails(publicationNumber: string, options: { fresh?: boolean } = {}): Promise<TenderDetails> {
    return this.#fetcher.get(
      detailUrl(publicationNumber),
      (html) => {
        const details = parseDetailPage(html);
        if (details.publicationNumber !== publicationNumber) {
          throw new UnexpectedPageError(
            `Asked for tender ${publicationNumber} and got ${details.publicationNumber}`,
          );
        }
        return details;
      },
      options,
    );
  }
}
