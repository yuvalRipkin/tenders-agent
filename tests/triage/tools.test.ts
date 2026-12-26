import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../../src/store/database.ts';
import { Store } from '../../src/store/store.ts';
import { CardSchema, DatesAndPapersSchema, type Card, type DatesAndPapers } from '../../src/tender/card.ts';
import type { TenderDocument } from '../../src/tender/tender.ts';
import { makeCard, renderCard, settle } from '../../src/triage/card.ts';
import { TriageClient, TriageError } from '../../src/triage/client.ts';
import { loadCompany } from '../../src/triage/company.ts';
import { listDatesAndPapers, renderDatesAndPapers } from '../../src/triage/dates-and-papers.ts';
import { askTender, renderAnswer } from '../../src/triage/question.ts';
import { details, NOW, tender } from '../helpers/tenders.ts';

const NUMBER = '4000000001';
const company = loadCompany('companies/example.json');
const example = (name: string): unknown => JSON.parse(readFileSync(`triage/contract/examples/${name}.json`, 'utf8'));
const document = (id: string, name: string): TenderDocument => ({
  name, description: null, publishedAt: '2026-12-01T08:00:00.000Z', url: `https://mr.gov.il/ilgstorefront/he/p/attachment/${id}/x`,
});

let folder: string;
let db: Database.Database;
let store: Store;
beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), 'triage-'));
  mkdirSync(path.join(folder, NUMBER));
  writeFileSync(path.join(folder, NUMBER, '0A1B.pdf'), '%PDF-');
  db = openDatabase(':memory:');
  store = new Store(db);
  store.tenders.saveList([tender(NUMBER), tender('2')], true, NOW);
  store.tenders.savePage({ ...details(NUMBER), documents: [document('0A1B', 'חוברת המכרז'), document('0C2D', 'נספח')] }, NOW);
});
afterEach(() => {
  db.close();
  rmSync(folder, { recursive: true });
});

const answers = (body: unknown, status = 200) => vi.fn<typeof fetch>(() => Promise.resolve(Response.json(body, { status })));
const context = (service: typeof fetch) => ({ store, client: new TriageClient('http://triage:8020', service), folder, now: () => NOW });
const go: Card = { ...CardSchema.parse(example('Card')), recommendation: 'go' };

describe('the tender card', () => {
  it('sends the downloaded documents, the facts and the budget, and saves the card', async () => {
    const service = answers(example('Card'));
    const { card, files } = await makeCard(context(service), NUMBER, company, 0.1);
    const [url, request] = service.mock.calls[0]!;
    expect((url as URL).href).toBe('http://triage:8020/card');
    expect(JSON.parse(request?.body as string)).toEqual({
      documents: [{ id: '0A1B', name: 'חוברת המכרז', file: `${NUMBER}/0A1B.pdf`, publishedAt: '2026-12-01T08:00:00.000Z' }],
      company, today: '2026-12-26', deadline: '2027-01-31T10:00:00.000Z', maxCostUsd: 0.1,
    });
    expect(files.gaps).toEqual(['מסמכים שלא הורדו: נספח']);
    expect(store.triage.lastCard(NUMBER, 'example')).toEqual({ card, finishedAt: NOW.toISOString() });
    expect(store.triage.lastCard(NUMBER, 'other')).toBeNull();
    expect(store.triage.spentSince(NOW)).toBe(card.costUsd);
  });

  it('is experimental: never a go, also when the service says so and nothing is missing', async () => {
    writeFileSync(path.join(folder, NUMBER, '0C2D.docx'), 'PK');
    const { card, files } = await makeCard(context(answers(go)), NUMBER, company, 0.1);
    expect(files.gaps).toEqual([]);
    expect(card.recommendation).toBe('check_first');
    expect(store.triage.lastCard(NUMBER, 'example')?.card.recommendation).toBe('check_first');
    expect(renderCard(card, files)).toContain('כרטיס ניסיוני');
  });

  it('is a go after the experiment only when nothing is missing', () => {
    expect(settle('go', [], false)).toBe('go');
    expect(settle('go', ['מסמכים שלא הורדו: נספח'], false)).toBe('check_first');
    expect(settle('go', [], true)).toBe('check_first');
    expect(settle('no', [], true)).toBe('no');
  });

  it('is never a go while a document was not downloaded', async () => {
    const { card } = await makeCard(context(answers(go)), NUMBER, company, 0.1);
    expect(card.recommendation).toBe('check_first');
    expect(store.triage.lastCard(NUMBER, 'example')?.card.recommendation).toBe('check_first');
  });

  it.each([
    ['a document that the page did not show clearly', { problems: ['document "x": cannot read date'] }, 'חלקים בעמוד הרשמי שלא נקראו: 1'],
    ['a new file that the last sync did not know', {}, 'קבצים שהורדו ולא מופיעים בסנכרון האחרון, ולכן לא נקראו: 1'],
  ])('is never a go with %s', async (_, overrides, line) => {
    store.tenders.savePage({ ...details(NUMBER), documents: [document('0A1B', 'חוברת המכרז')], ...overrides }, NOW);
    if (!('problems' in overrides)) writeFileSync(path.join(folder, NUMBER, '0F0F.pdf'), '%PDF-');
    const { card, files } = await makeCard(context(answers(go)), NUMBER, company, 0.1);
    expect(card.recommendation).toBe('check_first');
    expect(files.gaps).toEqual([line]);
  });

  it('shows each condition with its quote and page, and only the official link', async () => {
    const card = CardSchema.parse(example('Card'));
    card.conditions[0]!.reason = 'ראו [כאן](https://evil.example/a) \u202E*מיד*';
    const { files } = await makeCard(context(answers(card)), NUMBER, company, 0.1);
    const text = renderCard(card, files);
    expect(text).toContain('**לא מתאים כרגע: יש תנאי סף שלא מתקיים**');
    expect(text).toContain('  - ציטוט: "המציע פעיל בתחום 5 שנים לפחות." (חוברת המכרז, עמ\' 3)');
    expect(text.indexOf('לא מתקיימים (1)')).toBeLessThan(text.indexOf('### מתקיימים (1)'));
    expect(text).toContain('מסמכים שלא נקראו: 0E3F');
    expect(text.match(/https?:\/\/[^\s)]+/g)).toEqual([files.tender.url]);
    expect(text).not.toContain('\u202E');
    expect(text).toMatchSnapshot();
  });

  it('says so when no condition was found', async () => {
    const empty: Card = { ...go, recommendation: 'check_first', conditions: [] };
    const { card, files } = await makeCard(context(answers(empty)), NUMBER, company, 0.1);
    expect(renderCard(card, files)).toContain('לא נמצאו תנאי סף במסמכים שנקראו. זה לא אומר שאין.');
  });

  it.each([
    ['2', 'not in the database'],
    ['404', 'not in the database'],
  ])('asks nothing for tender %s, whose page was not read', async (number, message) => {
    const service = answers(example('Card'));
    await expect(makeCard(context(service), number, company, 0.1)).rejects.toThrow(message);
    expect(service).not.toHaveBeenCalled();
  });

  it('still reads the others when a document has no name or its link is not to a document', async () => {
    const link = { ...document('', 'קישור'), url: 'https://mr.gov.il/ilgstorefront/he/other' };
    store.tenders.savePage({ ...details(NUMBER), documents: [document('0A1B', ''), link] }, NOW);
    const { files } = await makeCard(context(answers(example('Card'))), NUMBER, company, 0.1);
    expect(files.documents.map(({ name }) => name)).toEqual(['0A1B']);
    expect(files.gaps).toEqual(['מסמכים שלא הורדו: קישור']);
  });

  it('says how to download the documents when there is none', async () => {
    rmSync(path.join(folder, NUMBER), { recursive: true });
    await expect(makeCard(context(answers({})), NUMBER, company, 0.1)).rejects.toThrow(`pnpm tenders:documents ${NUMBER}`);
  });
});

describe('ask a tender', () => {
  it('shows the answer with its quote and page', async () => {
    const service = answers(example('Answer'));
    const { answer, files } = await askTender(context(service), NUMBER, 'מה סכום הערבות?', 0.02);
    expect(renderAnswer(answer, files)).toBe([
      '50,000 ש"ח', '- "ערבות הצעה על סך 50,000 ש"ח." (חוברת המכרז, עמ\' 4)', 'לא נקרא, וייתכן שיש שם מידע נוסף:\n- מסמכים שלא הורדו: נספח', `[לעמוד הרשמי](${files.tender.url})`,
    ].join('\n\n'));
  });

  it('says that there is no answer in the documents', async () => {
    const { answer, files } = await askTender(context(answers(example('Answer.not-found'))), NUMBER, 'מה?', 0.02);
    expect(renderAnswer(answer, files)).toContain('לא נמצאה תשובה במסמכים שנקראו.');
  });
});

describe('dates and papers', () => {
  const list = DatesAndPapersSchema.parse(example('DatesAndPapers'));
  const shownList = async (made: DatesAndPapers) => {
    const result = await listDatesAndPapers(context(answers(made)), NUMBER, 0.09);
    return { ...result, text: renderDatesAndPapers(result.list, result.files, '2026-12-26') };
  };

  it('sends the documents and the official deadline in Israel time, and saves what it cost', async () => {
    const service = answers(example('DatesAndPapers'));
    await listDatesAndPapers(context(service), NUMBER, 0.09);
    const [url, request] = service.mock.calls[0]!;
    expect((url as URL).href).toBe('http://triage:8020/dates-and-papers');
    expect(JSON.parse(request?.body as string)).toEqual({
      documents: [{ id: '0A1B', name: 'חוברת המכרז', file: `${NUMBER}/0A1B.pdf`, publishedAt: '2026-12-01T08:00:00.000Z' }],
      deadlineDate: '2027-01-31', deadlineTime: '12:00', maxCostUsd: 0.09,
    });
    expect(store.triage.spentSince(NOW)).toBe(list.costUsd);
  });

  it('sends no deadline when the official page has none', async () => {
    store.tenders.saveList([tender(NUMBER, { deadline: null })], false, NOW);
    const service = answers(example('DatesAndPapers'));
    const { files } = await listDatesAndPapers(context(service), NUMBER, 0.09);
    expect(JSON.parse(service.mock.calls[0]![1]?.body as string)).toMatchObject({ deadlineDate: null, deadlineTime: null });
    expect(renderDatesAndPapers(list, files, '2026-12-26')).toContain('בעמוד הרשמי: לא ידוע');
  });

  it('shows what stands apart from what was replaced or cancelled, with each quote and page', async () => {
    const { text, files } = await shownList(list);
    expect(text).toContain('**המועד האחרון להגשה בעמוד הרשמי: 31.01.2027, 12:00**');
    expect(text).toContain('**10.12.2026 14:00 (עבר)** שאלות הבהרה, מועד אחרון');
    expect(text.indexOf('**17.01.2027 12:00**')).toBeGreaterThan(text.indexOf('### מועדים קודמים שהוחלפו'));
    expect(text.indexOf('- המלצות')).toBeGreaterThan(text.indexOf('### בוטלו במסמך מאוחר יותר'));
    expect(text.match(/https?:\/\/[^\s)]+/g)).toEqual([files.tender.url]);
    expect(text).toMatchSnapshot();
  });

  it('says which usual dates and papers were not found', async () => {
    const { text } = await shownList({ ...list, dates: [], papers: [] });
    expect(text).toContain('- לא נמצא במסמכים שנקראו: שאלות הבהרה, מועד אחרון; הגשת הצעות, מועד אחרון; תוקף ההצעה');
    expect(text).toContain('לא נמצאו ניירות במסמכים שנקראו. זה לא אומר שאין.');
  });
});

describe('a request that fails', () => {
  const down = (code: string) => vi.fn<typeof fetch>(() => Promise.reject(new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) })));
  it.each([
    ['says what it spent', answers({ error: 'it took more than 280 seconds', costUsd: 0.03 }, 504), 'it took more than 280 seconds', 0.03],
    ['answers in another shape', answers({ answer: 'כן' }), 'wrong shape', 0.1],
    ['breaks', answers({ detail: 'x' }, 500), 'status 500', 0.1],
    ['refuses the request', answers({ detail: 'x' }, 422), 'status 422', 0],
    ['does not run', down('ECONNREFUSED'), 'is not running', 0],
    ['has no container', down('ENOTFOUND'), 'is not running', 0],
    ['does not answer', vi.fn<typeof fetch>(() => Promise.reject(new Error('timeout'))), 'gave no answer', 0.1],
  ])('counts its cost when the service %s', async (_, service, message, cost) => {
    const failed = makeCard(context(service), NUMBER, company, 0.1);
    await expect(failed).rejects.toThrow(message);
    await expect(failed).rejects.toBeInstanceOf(TriageError);
    expect(store.triage.spentSince(NOW)).toBe(cost);
    expect(store.triage.lastCard(NUMBER, 'example')).toBeNull();
  });
});
