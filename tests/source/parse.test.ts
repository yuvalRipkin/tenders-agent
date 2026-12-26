import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseDetailPage, parseSearchPage } from '../../src/source/mr-gov-il/parse.ts';
import { UnexpectedPageError } from '../../src/source/polite-fetcher.ts';

const fixture = (name: string) => readFileSync(`tests/fixtures/mr-gov-il/${name}`, 'utf8');
const searchHtml = fixture('search-page-1.html');
const detailHtml = fixture('detail-4000620575.html');

describe('parseSearchPage', () => {
  it('reads every result on the page', () => {
    const page = parseSearchPage(searchHtml);
    expect(page.total).toBe(9096);
    expect(page.problems).toEqual([]);
    expect(page.tenders).toHaveLength(20);
    expect(page.tenders.every((t) => t.status === 'open' && t.deadline && t.updatedOn)).toBe(true);
  });

  it('normalises the fields of a result', () => {
    expect(parseSearchPage(searchHtml).tenders[3]).toEqual({
      publicationNumber: '4000624931',
      title: 'מכרז 94/2026- לאספקת שירותי גישה לאינטרנט (ISP) ושירותים נלווים עבור משרד המשפטים',
      type: 'מכרז פומבי',
      publisher: 'משרד המשפטים',
      status: 'open',
      statusText: 'עודכן',
      procedureNumber: '94-2026',
      publishedOn: '2026-11-25',
      updatedOn: '2026-12-24',
      deadline: '2027-01-10T10:00:00.000Z',
      url: 'https://mr.gov.il/ilgstorefront/he/p/4000624931',
    });
  });

  it('reads which text the site searched for', () => {
    expect(parseSearchPage(fixture('search-none.html')).searchedText).toBe('קזזקזזקז');
    expect(parseSearchPage(searchHtml).searchedText).toBeNull();
  });

  it('reads upcoming tenders, also those with no deadline yet', () => {
    const page = parseSearchPage(fixture('search-upcoming.html'));
    expect(page).toMatchObject({ total: 15, results: 15, problems: [] });
    expect(page.tenders.every((t) => t.status === 'upcoming')).toBe(true);
    expect(page.tenders.filter((t) => t.deadline === null)).toHaveLength(8);
  });

  it('never calls a status it does not know open', () => {
    const [first] = parseSearchPage(searchHtml.replace('>עודכן<', '>סטטוס חדש לגמרי<')).tenders;
    expect(first).toMatchObject({ status: 'unknown', statusText: 'סטטוס חדש לגמרי' });
  });

  it('gives a null deadline when the source leaves it empty', () => {
    const [first] = parseSearchPage(searchHtml.replace('31/01/2027 12:00', '')).tenders;
    expect(first).toMatchObject({ publicationNumber: '4000625614', deadline: null });
  });

  it('reports a missing deadline field, which could be a layout change', () => {
    const page = parseSearchPage(searchHtml.replace('מועד אחרון להגשה', 'מועד אחר'));
    expect(page.tenders).toHaveLength(20);
    expect(page.problems).toEqual(['/ilgstorefront/he/p/4000625614: no deadline field']);
  });

  it('reports a result it cannot read and keeps the rest', () => {
    const page = parseSearchPage(searchHtml.replace('31/01/2027 12:00', '31/02/2027 12:00'));
    expect(page.tenders).toHaveLength(19);
    expect(page.problems).toEqual([
      '/ilgstorefront/he/p/4000625614: cannot read deadline: "31/02/2027 12:00"',
    ]);
  });

  it('rejects a page that is not a result page', () => {
    expect(() => parseSearchPage('<html><body>Checking your browser</body></html>')).toThrow(
      UnexpectedPageError,
    );
  });
});

describe('parseDetailPage', () => {
  it('normalises the tender', () => {
    const { topics, documents, ...tender } = parseDetailPage(detailHtml);
    expect(tender).toEqual({
      publicationNumber: '4000620575',
      title: 'מכרז מרכזי 2-2026 לשירותי ייעוץ בתחומי תכנון מדיניות והיבטים נלויים',
      type: 'מכרז מרכזי',
      publisher: 'משרד האוצר - מינהל הרכש הממשלתי',
      status: 'open',
      statusText: 'עודכן',
      procedureNumber: '02-2026',
      publishedOn: '2026-08-06',
      updatedOn: '2026-12-01',
      problems: [],
      submissionOpensAt: '2027-01-11T06:00:00.000Z',
      deadline: '2027-01-14T10:00:00.000Z',
      url: 'https://mr.gov.il/ilgstorefront/he/p/4000620575',
    });
    expect(topics).toHaveLength(10);
    expect(topics).toContain('שירותי מידע');
    expect(documents).toHaveLength(6);
    expect(documents[1]).toEqual({
      name: 'חוברת המכרז',
      description: 'מסמכי המכרז בקובץ PDF',
      publishedAt: '2026-08-06T09:43:00.000Z',
      url: `https://mr.gov.il/ilgstorefront/he/p/attachment/005056BF4F1A1FE1A4AF681F396DF2F8/${encodeURIComponent('חוברת המכרז')}`,
    });
  });

  it('leaves out the contact person', () => {
    const contact =
      '<div class="bid-contact-wrapper"><div class="bid-contact-name">איש קשר: פלוני אלמוני</div></div>';
    const html = detailHtml.replace('<div class="bid-details-wrapper', `${contact}<div class="bid-details-wrapper`);
    expect(html).toContain('פלוני');
    expect(JSON.stringify(parseDetailPage(html))).not.toContain('פלוני');
  });

  it('reports a document it cannot read and keeps the tender', () => {
    const at = detailHtml.indexOf('related-documents-wrapper-desktop');
    const html = detailHtml.slice(0, at) + detailHtml.slice(at).replace('06/08/2026 13:53', '06/08/2026');
    const details = parseDetailPage(html);
    expect(details.documents).toHaveLength(5);
    expect(details.problems).toEqual(['document "אחר": cannot read date: "06/08/2026"']);
  });

  it('rejects a page that is not a tender', () => {
    expect(() => parseDetailPage(searchHtml)).toThrow(UnexpectedPageError);
  });
});

describe('saved pages', () => {
  it.each(readdirSync('tests/fixtures/mr-gov-il'))('%s has no script, session value or contact person', (name) => {
    expect(fixture(name)).not.toMatch(/<script|<input|<img|CSRF|jsessionid|bid-contact|איש קשר/i);
  });
});
