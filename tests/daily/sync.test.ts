import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { SqliteSaver } from '@langchain/langgraph-checkpoint-sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TendersAgent } from '../../src/graph/run.ts';
import { createLogger } from '../../src/log.ts';
import { loadProfile } from '../../src/profile.ts';
import { parseSearchPage } from '../../src/source/mr-gov-il/parse.ts';
import { MrGovIlSource, type SearchResult } from '../../src/source/mr-gov-il/source.ts';
import { OutsideVisitWindowError, PoliteFetcher, SourceBlockedError } from '../../src/source/polite-fetcher.ts';
import type { Tender, TenderDetails } from '../../src/tender/tender.ts';
import { openDatabase } from '../../src/store/database.ts';
import { Store } from '../../src/store/store.ts';
import { syncTenders } from '../../src/daily/sync.ts';
import { details, NOW, tender } from '../helpers/tenders.ts';

const day = (n: number) => new Date(NOW.getTime() + n * 24 * 60 * 60_000);

let dir: string;
let db: Database.Database;
let store: Store;
let asked: string[];
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'sync-'));
  db = openDatabase(path.join(dir, 'agent.sqlite'));
  store = new Store(db);
  asked = [];
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true });
});

const log = createLogger({ write: () => undefined });

/** One sync on a day when the site lists these tenders. */
function sync(
  now: Date,
  tenders: Tender[],
  options: { list?: Partial<SearchResult>; page?: (number: string) => Partial<TenderDetails> } = {},
) {
  asked = [];
  return syncTenders({
    store,
    log,
    now: () => now,
    source: {
      searchTenders: () =>
        Promise.resolve({
          tenders, total: tenders.length, pagesRead: 1, complete: true, failure: null, duplicatesRemoved: 0, problems: [], unreadable: [], ...options.list,
        }),
      getTenderDetails: (number) => {
        asked.push(number);
        const listed = tenders.find((t) => t.publicationNumber === number);
        // `then` so that a page that throws rejects.
        return Promise.resolve().then(() => ({ ...details(number, listed), ...options.page?.(number) }));
      },
    },
  });
}

describe('the daily sync', () => {
  it('reads every page the first time, and then only new and changed ones', async () => {
    const first = await sync(day(0), [tender('1'), tender('2'), tender('3')]);
    expect(asked.toSorted()).toEqual(['1', '2', '3']);
    expect(first.metrics).toMatchObject({ listed: 3, added: 3, changed: 0, delisted: 0, pagesRead: 3, pagesLeft: 0 });

    await sync(day(1), [tender('1'), tender('2'), tender('3')]);
    expect(asked).toEqual([]);

    const third = await sync(day(2), [
      tender('1'),
      tender('2', { updatedOn: '2026-12-27' }),
      tender('3', { deadline: '2027-02-28T10:00:00.000Z' }),
      tender('4'),
    ]);
    expect(asked.toSorted()).toEqual(['2', '3', '4']);
    expect(third.metrics).toMatchObject({ added: 1, changed: 2, pagesRead: 3 });
  });

  it('reads a page again when it was read on the day of its update, because more can change that day', async () => {
    const updated = [tender('1', { updatedOn: '2026-12-26' })];
    await sync(day(0), updated);
    await sync(day(1), updated);
    expect(asked).toEqual(['1']);
    await sync(day(2), updated);
    expect(asked).toEqual([]);
  });

  it('does not read pages of tenders that cannot be bid on', async () => {
    await sync(day(0), [tender('1', { deadline: NOW.toISOString() }), tender('2', { deadline: null })]);
    expect(asked).toEqual([]);
  });

  it('marks a tender that left the list as not open, and opens it when it is back', async () => {
    await sync(day(0), [tender('1'), tender('2')]);
    expect((await sync(day(1), [tender('1')])).metrics).toMatchObject({ complete: true, delisted: 1 });
    expect(store.tenders.getTender('2')?.status).toBe('unknown');
    expect(store.tenders.openTenders().map((t) => t.publicationNumber)).toEqual(['1']);
    expect((await sync(day(2), [tender('1')])).metrics?.delisted).toBe(0);
    await sync(day(3), [tender('1'), tender('2')]);
    expect(store.tenders.getTender('2')?.status).toBe('open');
  });

  it.each<[string, Partial<SearchResult>]>([
    ['the list moved', { complete: false }],
    ['a result without a link could not be read', { total: 2, unreadable: [null] }],
    ['the site stopped answering', { total: 2, complete: false, failure: 'SourceBlockedError: 403' }],
  ])('takes nothing off when %s', async (_, list) => {
    await sync(day(0), [tender('1'), tender('2')]);
    const { metrics, error } = await sync(day(1), [tender('1')], { list });
    expect(metrics).toMatchObject({ complete: false, delisted: 0 });
    expect(error).toBe(list.failure ?? null);
    expect(store.tenders.getTender('2')?.status).toBe('open');
  });

  it('keeps only the tender whose result could not be read, and takes the others off', async () => {
    await sync(day(0), [tender('1'), tender('2'), tender('3')]);
    const { metrics } = await sync(day(1), [tender('1')], { list: { total: 2, unreadable: ['2'] } });
    expect(metrics).toMatchObject({ complete: true, delisted: 1 });
    expect([store.tenders.getTender('2')?.status, store.tenders.getTender('3')?.status]).toEqual(['open', 'unknown']);
  });

  it('keeps the listed deadline and status when the page does not show them', async () => {
    await sync(day(0), [tender('1')], { page: () => ({ status: 'unknown', statusText: 'חדש מאוד', deadline: null }) });
    expect(store.tenders.getTender('1')).toEqual(tender('1'));
  });

  it('continues with the pages that are left after it was cut short', async () => {
    const tenders = [tender('1'), tender('2'), tender('3')];
    let read = 0;
    const cut = await sync(day(0), tenders, {
      page: () => {
        read += 1;
        if (read > 1) throw new OutsideVisitWindowError('closed');
        return {};
      },
    });
    expect(cut).toMatchObject({ status: 'completed', error: 'OutsideVisitWindowError: closed', metrics: { pagesRead: 1, pagesFailed: 0, pagesLeft: 2 } });
    await sync(day(1), tenders);
    expect(asked).toHaveLength(2);
  });

  it('asks for a page that failed after the others, and takes turns between such pages', async () => {
    const tenders = [tender('1'), tender('2'), tender('3')];
    const page = (number: string) => {
      if (number !== '1') throw new SourceBlockedError('403');
      return {};
    };
    const order: string[][] = [];
    for (const n of [0, 1, 2, 3]) {
      await sync(day(n), tenders, { page });
      order.push(asked);
    }
    expect(order).toEqual([['3'], ['2'], ['1', '3'], ['2']]);
    await sync(day(4), tenders);
    expect(asked).toEqual(['3', '2']);
  });

  it('goes on after a page that is missing', async () => {
    const { metrics } = await sync(day(0), [tender('1'), tender('2')], {
      page: (number) => {
        if (number === '2') throw new Error('answered 404');
        return {};
      },
    });
    expect(metrics).toMatchObject({ pagesRead: 1, pagesFailed: 1 });
  });

  it('uses the status and deadline of a page, which is newer than the list, and says that they differ', async () => {
    const { metrics } = await sync(day(0), [tender('1')], { page: () => ({ status: 'cancelled', statusText: 'מבוטל', title: 'אחר' }) });
    expect(store.tenders.getTender('1')).toMatchObject({ status: 'cancelled', title: tender('1').title });
    expect(metrics?.hiddenChanges).toBe(1);
    await sync(day(1), [tender('1')]);
    expect(store.tenders.getTender('1')?.status).toBe('cancelled');
    await sync(day(2), [tender('1', { updatedOn: '2026-12-27' })]);
    expect(store.tenders.getTender('1')?.status).toBe('open');
  });

  it('notices a document that is newer than the update date', async () => {
    const document = { name: 'א', description: null, publishedAt: '2026-12-25T08:00:00.000Z', url: 'https://mr.gov.il/x' };
    const { metrics } = await sync(day(0), [tender('1')], { page: () => ({ documents: [document] }) });
    expect(metrics?.hiddenChanges).toBe(1);
  });

  it('records a list that could not be read, and changes nothing', async () => {
    await sync(day(0), [tender('1')]);
    await expect(sync(day(1), [])).rejects.toThrow('empty');
    expect(store.tenders.getTender('1')?.status).toBe('open');
    expect(store.days.isDayDone(day(1), ['p'])).toBe(true);
    expect(store.tenders.lastSync()?.startedAt).toBe(day(0).toISOString());
  });

  it('refuses to start outside the visiting hours, without using up the day', async () => {
    const early = new Date('2026-12-26T03:59:00Z');
    await expect(sync(early, [tender('1')])).rejects.toThrow('04:00 to 08:45');
    expect(store.days.isDayDone(early, ['p'])).toBe(false);
  });

  it('runs one at a time', async () => {
    const release = store.tenders.lockSync();
    await expect(sync(day(0), [tender('1')])).rejects.toThrow(/Another sync/);
    release();
  });
});

describe('from the saved pages of the site to a report', () => {
  const listPage = readFileSync('tests/fixtures/mr-gov-il/search-page-1.html', 'utf8').replace('9,096', '20');
  const detailPage = readFileSync('tests/fixtures/mr-gov-il/detail-4000620575.html', 'utf8');
  const cyber = '4000627050';

  it('reads the site in the morning, reports at night, and repeats neither', async () => {
    let clock = NOW.getTime();
    const requested: string[] = [];
    const runSync = () => {
      requested.length = 0;
      const fetcher = new PoliteFetcher({
        cacheDir: path.join(dir, 'cache'),
        now: () => clock,
        sleep: (ms) => {
          clock += ms;
          return Promise.resolve();
        },
        fetch: (input) => {
          const url = new URL(input as string);
          requested.push(url.pathname);
          const number = /\/p\/(\d+)$/.exec(url.pathname)?.[1];
          return Promise.resolve(new Response(number ? detailPage.replaceAll('4000620575', number) : listPage));
        },
      });
      return syncTenders({ source: new MrGovIlSource(fetcher), store, now: () => new Date(clock), log });
    };
    const shown: string[] = [];
    const runAgent = async () => {
      const checkpointer = SqliteSaver.fromConnString(path.join(dir, 'checkpoints.sqlite'));
      const agent = new TendersAgent({
        store,
        checkpointer,
        log,
        now: () => new Date(clock),
        models: {
          investigate: () => Promise.resolve({ value: null, costUsd: 0 }),
          evaluate: (_, tenders) => {
            shown.push(...tenders.map((t) => t.publicationNumber));
            return Promise.resolve({
              value: tenders.map(({ publicationNumber }) => ({
                publicationNumber,
                verdict: publicationNumber === cyber ? ('match' as const) : ('reject' as const),
                score: publicationNumber === cyber ? 90 : 0,
                confidence: 1,
                reason: 'סייבר',
              })),
              costUsd: 0,
            });
          },
        },
      });
      try {
        return await agent.start(loadProfile('profiles/software.json'));
      } finally {
        checkpointer.db.close();
      }
    };

    expect((await runSync()).metrics).toMatchObject({ listed: 20, complete: true, pagesRead: 20 });
    expect(requested).toHaveLength(21);
    // 21 requests are at least 200 seconds apart from first to last.
    expect(clock - NOW.getTime()).toBeGreaterThanOrEqual(200_000);

    clock = Date.parse('2026-12-26T22:00:00Z');
    requested.length = 0;
    const { report } = await runAgent();
    expect(report).toContain(`https://mr.gov.il/ilgstorefront/he/p/${cyber}`);
    expect(requested).toEqual([]);

    clock = Date.parse('2026-12-27T04:15:00Z');
    expect((await runSync()).metrics).toMatchObject({ added: 0, changed: 0, delisted: 0, pagesRead: 0 });
    expect(requested).toHaveLength(1);
    expect((await runAgent()).report).toBeNull();
    // Every tender that the filter keeps is judged, and only once.
    expect(shown).toContain(cyber);
    expect(shown).toHaveLength(16);
    expect(new Set(shown).size).toBe(16);
  });

  it('knows every tender of the page', () => {
    expect(parseSearchPage(listPage).tenders).toHaveLength(20);
  });
});
