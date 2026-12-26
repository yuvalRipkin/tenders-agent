import { israelDate } from '../israel-time.ts';
import { errorText, type Logger } from '../log.ts';
import type { MrGovIlSource, SearchResult } from '../source/mr-gov-il/source.ts';
import { isSourceFailure, isVisitAllowed, OutsideVisitWindowError } from '../source/polite-fetcher.ts';
import type { Store } from '../store/store.ts';
import type { SyncMetrics, SyncRecord } from '../store/tenders.ts';
import { BIDDABLE_STATUSES } from '../tender/filter.ts';
import type { TenderDetails, Tender } from '../tender/tender.ts';

/** 2,000 tenders. The open list had 22 pages on 2026-12-25. */
const MAX_LIST_PAGES = 100;

export interface SyncDeps {
  source: Pick<MrGovIlSource, 'searchTenders' | 'getTenderDetails'>;
  store: Store;
  now: () => Date;
  log: Logger;
}

/**
 * Brings the saved tenders up to date with mr.gov.il. It reads the whole list of open tenders, and
 * then only the pages of tenders that are new or changed. Each page is saved at once, so a sync that
 * was cut short continues in the next one.
 *
 * Throws when nothing of the list could be read.
 */
export async function syncTenders({ source, store, now, log }: SyncDeps): Promise<SyncRecord> {
  const release = store.tenders.lockSync();
  try {
    // Before the sync is recorded, so that trying too early does not use up the day.
    if (!isVisitAllowed(now())) {
      throw new OutsideVisitWindowError('mr.gov.il allows automated visits only from 04:00 to 08:45 UTC');
    }
    const id = store.tenders.startSync(now());
    log.info('sync started');
    let list: SearchResult;
    try {
      list = await source.searchTenders({ statuses: BIDDABLE_STATUSES, maxPages: MAX_LIST_PAGES });
      if (list.tenders.length === 0) throw new Error('The list of open tenders is empty');
    } catch (err) {
      store.tenders.finishSync(id, { status: 'failed', error: errorText(err), metrics: null }, now());
      log.error({ err }, 'sync failed');
      throw err;
    }
    for (const problem of list.problems) log.warn({ problem }, 'problem');

    // A result that could not be read is still on the list, so its tender stays as it is.
    const unreadable = list.unreadable.filter((number) => number !== null);
    const complete = list.complete && unreadable.length === list.unreadable.length;
    if (!complete) log.warn({ read: list.tenders.length, total: list.total }, 'the list is not whole, so no tender was taken off');
    const counts = store.tenders.saveList(list.tenders, complete, now(), unreadable);
    const pages = await readPages({ source, store, now, log }, list);

    const metrics: SyncMetrics = {
      listed: list.tenders.length,
      complete,
      ...counts,
      ...pages.counts,
      pagesLeft: store.tenders.pagesToRead(now()).length,
    };
    store.tenders.finishSync(id, { status: 'completed', error: pages.failure, metrics }, now());
    log.info({ ...metrics, ...(pages.failure ? { failure: pages.failure } : {}) }, 'sync finished');
    return store.tenders.getSync(id)!;
  } finally {
    release();
  }
}

async function readPages({ source, store, now, log }: SyncDeps, list: SearchResult) {
  const counts = { pagesRead: 0, pagesFailed: 0, hiddenChanges: 0 };
  let { failure } = list;
  if (failure) return { counts, failure };

  const listed = new Map(list.tenders.map((t) => [t.publicationNumber, t]));
  const numbers = store.tenders.pagesToRead(now());
  log.info({ pages: numbers.length }, 'reading the pages of new and changed tenders');
  for (const number of numbers) {
    let details: TenderDetails;
    try {
      details = await source.getTenderDetails(number, { fresh: true });
    } catch (err) {
      // Closing time says nothing about this page.
      if (!(err instanceof OutsideVisitWindowError)) {
        store.tenders.pageFailed(number, now());
        counts.pagesFailed += 1;
      }
      log.warn({ publicationNumber: number, err }, 'a page was not read');
      if (!isSourceFailure(err)) continue;
      failure = errorText(err);
      break;
    }
    store.tenders.savePage(details, now());
    counts.pagesRead += 1;
    if (details.problems.length > 0) {
      log.warn({ publicationNumber: number, problems: details.problems.length }, 'parts of a page were not read');
    }
    const hidden = hiddenChange(details, listed.get(number));
    if (hidden) {
      counts.hiddenChanges += 1;
      log.warn({ publicationNumber: number, problem: hidden }, 'the list may not show every change');
    }
  }
  return { counts, failure };
}

/**
 * Reading only changed tenders is safe while the list shows every change. This looks for signs that
 * it does not, on the pages that were read anyway.
 */
function hiddenChange(page: TenderDetails, listed: Tender | undefined): string | null {
  const newest = page.documents.map((d) => d.publishedAt ?? '').sort().at(-1);
  if (newest && page.updatedOn && israelDate(new Date(newest)) > page.updatedOn) {
    return 'a document is newer than the update date';
  }
  const differs = (['statusText', 'updatedOn', 'deadline'] as const).filter((field) => listed && page[field] !== listed[field]);
  return differs.length > 0 ? `the page and the list differ in ${differs.join(', ')}` : null;
}
