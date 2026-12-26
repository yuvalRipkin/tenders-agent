import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MrGovIlSource } from '../../src/source/mr-gov-il/source.ts';
import { searchUrl } from '../../src/source/mr-gov-il/urls.ts';
import { PoliteFetcher } from '../../src/source/polite-fetcher.ts';
import { dedupeTenders, type Tender } from '../../src/source/tender.ts';

const fixture = (name: string) => readFileSync(`tests/fixtures/mr-gov-il/${name}`, 'utf8');
const firstPage = fixture('search-page-1.html');

/** A page with the same results under other publication numbers. */
const shifted = (by: number) =>
  firstPage.replace(/40006\d{5}/g, (n) => String(Number(n) + by * 1_000_000));

let cacheDir: string;
beforeEach(() => {
  cacheDir = mkdtempSync(path.join(tmpdir(), 'mr-gov-il-'));
});
afterEach(() => {
  rmSync(cacheDir, { recursive: true });
});

function sourceServing(respond: (url: URL) => string) {
  const requested: URL[] = [];
  const source = new MrGovIlSource(
    new PoliteFetcher({
      cacheDir,
      now: () => Date.parse('2026-12-26T05:00:00Z'),
      sleep: () => Promise.resolve(),
      fetch: (input) => {
        const url = new URL(input as string);
        requested.push(url);
        return Promise.resolve(new Response(respond(url)));
      },
    }),
  );
  return { source, requested };
}

describe('searchUrl', () => {
  it('matches the address the site uses for all tenders', () => {
    expect(searchUrl()).toBe(
      'https://mr.gov.il/ilgstorefront/he/search/?q=%3AupdateDate%3Aarchive%3Afalse&text=&s=TENDER',
    );
  });

  it('encodes a status twice, as the filter forms of the site do', () => {
    const q = new URL(searchUrl({ statuses: ['deadline_passed'] })).searchParams.get('q');
    expect(q).toBe(
      ':updateDate:archive:false:status:%D7%97%D7%9C%D7%A3+%D7%9E%D7%95%D7%A2%D7%93+%D7%94%D7%92%D7%A9%D7%94',
    );
  });

  it('sends free text in `text`, because the site ignores it in `q`', () => {
    const { searchParams } = new URL(searchUrl({ text: 'תוכנה:status:x' }));
    expect(searchParams.get('text')).toBe('תוכנה status x');
    expect(searchParams.get('q')).toBe(':updateDate:archive:false');
  });
});

describe('searchTenders', () => {
  it('fails when the site ignores the search text', async () => {
    const { source } = sourceServing(() => firstPage);
    await expect(source.searchTenders({ text: 'תוכנה' })).rejects.toThrow('ignored the search text');
  });

  it('accepts a search with no results as complete', async () => {
    const { source, requested } = sourceServing(() => fixture('search-none.html'));
    const result = await source.searchTenders({ text: 'קזזקזזקז', maxPages: 5 });
    expect(requested).toHaveLength(1);
    expect(result).toMatchObject({ tenders: [], total: 0, complete: true, problems: [] });
  });

  it('reads pages until the limit and says that the result is partial', async () => {
    const { source, requested } = sourceServing((url) => shifted(Number(url.searchParams.get('page') ?? 0)));
    const result = await source.searchTenders({ maxPages: 2 });
    expect(requested.map((u) => u.searchParams.get('page'))).toEqual([null, '1']);
    expect(result.tenders).toHaveLength(40);
    expect(result).toMatchObject({ total: 9096, pagesRead: 2, complete: false, duplicatesRemoved: 0 });
  });

  it('stops at the last page', async () => {
    const { source, requested } = sourceServing(() => firstPage.replace('9,096', '20'));
    const result = await source.searchTenders({ maxPages: 5 });
    expect(requested).toHaveLength(1);
    expect(result.complete).toBe(true);
  });

  it('removes a tender that moved to the next page while reading', async () => {
    const { source } = sourceServing((url) =>
      url.searchParams.has('page') ? shifted(1).replaceAll('4001625614', '4000627052') : firstPage,
    );
    const result = await source.searchTenders({ maxPages: 2 });
    expect(result.tenders).toHaveLength(39);
    expect(result.duplicatesRemoved).toBe(1);
  });

  it('says that the result may miss tenders when one moved between pages and the total did not change', async () => {
    const { source } = sourceServing((url) =>
      (url.searchParams.has('page') ? shifted(1).replaceAll('4001625614', '4000627052') : firstPage).replace('9,096', '40'),
    );
    const result = await source.searchTenders({ maxPages: 5 });
    expect(result).toMatchObject({ pagesRead: 2, total: 40, duplicatesRemoved: 1, complete: false });
  });

  it('keeps the pages it read when a later page fails', async () => {
    const { source } = sourceServing((url) =>
      url.searchParams.has('page') ? shifted(1).replaceAll('סטטוס', 'מצב') : firstPage,
    );
    const result = await source.searchTenders({ maxPages: 5 });
    expect(result.tenders).toHaveLength(20);
    expect(result).toMatchObject({ pagesRead: 1, complete: false });
    expect(result.failure).toMatch(/^UnexpectedPageError: No result on the page can be read/);
  });

  it('keeps the other pages when the only result on the last page cannot be read', async () => {
    const { source } = sourceServing((url) => {
      const html = firstPage.replace('9,096', '21');
      if (!url.searchParams.has('page')) return html;
      const head = html.slice(0, html.indexOf('<div class="result-container">'));
      return head + html.slice(html.lastIndexOf('<div class="result-container">')).replaceAll('סטטוס', 'מצב');
    });
    const result = await source.searchTenders({ maxPages: 5 });
    expect(result.tenders).toHaveLength(20);
    expect(result.problems).toEqual(['/ilgstorefront/he/p/4000627052: missing סטטוס']);
  });

  it.each([
    ['before the last', '60'],
    ['that is the last', '32'],
  ])('does not call the result complete when a page %s shows no results', async (_, total) => {
    const { source, requested } = sourceServing((url) => {
      const html = firstPage.replace('9,096', total);
      return url.searchParams.has('page') ? html.slice(0, html.indexOf('<div class="result-container">')) : html;
    });
    const result = await source.searchTenders({ maxPages: 5 });
    expect(requested).toHaveLength(2);
    expect(result).toMatchObject({ pagesRead: 2, complete: false });
  });

  it('says that the result may miss tenders when the list changed while reading', async () => {
    const { source } = sourceServing((url) =>
      url.searchParams.has('page')
        ? shifted(1).replace('9,096', '39')
        : firstPage.replace('9,096', '40'),
    );
    const result = await source.searchTenders({ maxPages: 5 });
    expect(result).toMatchObject({ pagesRead: 2, total: 39, complete: false });
  });

  it('accepts a last page that holds only a tender already read', async () => {
    const { source } = sourceServing((url) => {
      const html = firstPage.replace('9,096', '21');
      if (!url.searchParams.has('page')) return html;
      const start = html.lastIndexOf('<div class="result-container">');
      return html.slice(0, html.indexOf('<div class="result-container">')) + html.slice(start);
    });
    const result = await source.searchTenders({ maxPages: 5 });
    expect(result).toMatchObject({ pagesRead: 2, duplicatesRemoved: 1, complete: false });
  });

  it('drops results with a status that was not asked for', async () => {
    const { source } = sourceServing(() => firstPage.replace('>עודכן<', '>מבוטל<'));
    const result = await source.searchTenders({ statuses: ['open'], maxPages: 1 });
    expect(result.tenders).toHaveLength(19);
    expect(result.problems).toEqual(['1 results had a status that was not asked for']);
  });

  it('throws when the first page fails', async () => {
    const { source } = sourceServing(() => 'challenge');
    await expect(source.searchTenders({ maxPages: 2 })).rejects.toThrow('No result count');
  });

  it('reports a failure when the site ignores the page number', async () => {
    const { source } = sourceServing(() => firstPage);
    const result = await source.searchTenders({ maxPages: 2 });
    expect(result.failure).toMatch('ignored the page number');
    expect(result.tenders).toHaveLength(20);
  });
});

describe('getTenderDetails', () => {
  it('reads the tender', async () => {
    const { source, requested } = sourceServing(() => fixture('detail-4000620575.html'));
    const details = await source.getTenderDetails('4000620575');
    expect(requested[0]?.href).toBe('https://mr.gov.il/ilgstorefront/he/p/4000620575');
    expect(details.documents).toHaveLength(6);
  });

  it('rejects another tender, and an id that is not a number', async () => {
    const { source } = sourceServing(() => fixture('detail-4000620575.html'));
    await expect(source.getTenderDetails('4000620576')).rejects.toThrow('got 4000620575');
    await expect(source.getTenderDetails('../cart')).rejects.toThrow('Not a publication number');
  });
});

describe('dedupeTenders', () => {
  it('keeps the most recently updated record of a publication number', () => {
    const tender = (publicationNumber: string, updatedOn: string | null) =>
      ({ publicationNumber, updatedOn }) as Tender;
    expect(
      dedupeTenders([tender('1', '2026-12-01'), tender('2', null), tender('1', '2026-12-24'), tender('1', '2026-12-02')]),
    ).toEqual([tender('1', '2026-12-24'), tender('2', null)]);
  });
});
