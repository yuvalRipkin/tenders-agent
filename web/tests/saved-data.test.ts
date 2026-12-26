// The saved data is public, and is written into the page as it is. These tests check what must hold for it.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isBusinessType } from '../src/business-types.ts';
import { savedSource } from '../src/data/saved.ts';
import type { Replies, Text, Triage, Words } from '../src/data/types.ts';

const FOLDER = 'src/data/saved';
const source = savedSource(0);
const { tenders } = await source.tenders();
const company = await source.company();
const triages = [...(await source.triages()), await source.judge('4000626416', {}, await source.company())];
const answers = await Promise.all((await source.questions()).map(async ({ en }) => (await source.ask(en))!));

it.each(readdirSync(FOLDER))('%s holds no mail address, phone number or key', (file) => {
  const text = readFileSync(`${FOLDER}/${file}`, 'utf8');
  expect(text.match(/[\w.+-]+@[\w-]+\.\w+|(?<!\d)(?:\+972|0(?:[23489]|5\d|7\d))[- ]?\d{3}[- ]?\d{4}(?!\d)|\bsk-[\w-]{10,}/g)).toBeNull();
});

describe('tenders', () => {
  it('have a number once, both languages, a deadline and an official link', () => {
    expect(new Set(tenders.map(({ id }) => id)).size).toBe(tenders.length);
    for (const { id, title, publisher, closesAt, url, types, judgment } of tenders) {
      const texts: Text[] = [title, publisher, ...('reason' in judgment ? [judgment.reason] : [])];
      for (const { en, he } of texts) expect([en, he], id).toEqual([expect.stringMatching(/\S/), expect.stringMatching(/\S/)]);
      expect(closesAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/);
      expect(url).toBe(`https://mr.gov.il/ilgstorefront/he/p/${id}`);
      expect(types.length).toBeLessThanOrEqual(3);
      expect(types.every(isBusinessType)).toBe(true);
    }
  });
});

describe('triages', () => {
  it('have a quote and a source for every finding, and never more findings than they count', () => {
    for (const { tenderId, conditions, dates, papers, scoring, risks } of triages) {
      expect(tenders.some(({ id }) => id === tenderId)).toBe(true);
      for (const { total, items } of [...Object.values(conditions), dates, papers.withOffer, scoring, risks]) {
        expect(items.length).toBeLessThanOrEqual(total);
        for (const item of items) {
          expect(item.quote).toMatch(/\S/);
          expect(item.source.en).toMatch(/, p\. \d+$/);
        }
        // The app tells them apart by these words.
        expect(new Set(items.map(({ text }) => text.en)).size).toBe(items.length);
      }
    }
  });
});

describe('the questions before a triage', () => {
  const ID = '4000626416';
  const judge = async (replies: Replies) => (await source.judge(ID, replies, company)).conditions;

  it('quote the conditions that they are about', async () => {
    const questions = await source.read(ID, company);
    expect(questions.map(({ quotes }) => quotes.length)).toEqual([1, 1, 1, 1, 1, 1]);
    expect(questions[0]?.quotes[0]).toContain('[16] מיליון');
  });

  it('move only what was answered, and lose no condition', async () => {
    const before = await judge({});
    expect([before.notMet.total, before.unknown.total, before.met.total]).toEqual([0, 11, 1]);
    const after = await judge({ commitment: 'no', coordinators: 'no', holdings: 'no', insolvency: 'unknown' });
    expect([after.notMet.total, after.unknown.total, after.met.total]).toEqual([1, 9, 2]);
    expect(after.notMet.items[0]?.basis?.en).toBe('Checked against your answer: No. No document was checked.');
    const all = ({ notMet, unknown, met }: Triage['conditions']) => [notMet, unknown, met].flatMap(({ items }) => items.map(({ text }) => text.en)).toSorted();
    expect(all(after)).toEqual(all(before));
  });

  it('change the verdict when a condition is not met', async () => {
    const { verdict } = await source.judge(ID, { commitment: 'no', holdings: 'yes', 'shared-owner': 'yes' }, company);
    expect(verdict.en).toBe('Does not fit right now: 3 conditions are not met');
  });
});

describe('the talk about the company', () => {
  const [first, second] = [source.updateStart.suggestion!.en, 'From 2025 to 2026'];

  it('adds nothing twice', async () => {
    const once = await source.update(first, 0, company);
    const years = await source.update(second, 1, once!.company!);
    const again = await source.update(first, 0, years!.company!);
    expect(again).toMatchObject({ changes: [], done: true });
    expect(again!.company).toEqual(years!.company);
  });

  it('changes no other project when the one it asked about is gone', async () => {
    expect(await source.update(second, 1, company)).toMatchObject({ changes: [], done: true });
  });

  it('starts only for the company of the person', () => {
    for (const message of ['Update my company details', 'please change our details', 'לעדכן את פרטי החברה שלי']) expect(source.isUpdate(message), message).toBe(true);
    for (const message of ['What changed in the tender details?', 'Which company won?', 'מה השתנה במכרז?']) expect(source.isUpdate(message), message).toBe(false);
  });
});

describe('the company', () => {
  it('has the facts of the made-up company in the repository', () => {
    const example = JSON.parse(readFileSync('../companies/example.json', 'utf8')) as {
      foundedYear: number; turnover: { year: number; nis: number }[]; staff: { role: string; count: number }[]; certificates: string[]; projects: { customer: string; nis: number }[];
    };
    const number = (text: string) => Number(text.replaceAll(',', ''));
    const he = (words: Words) => (typeof words === 'string' ? words : words.he);
    expect({
      foundedYear: Number(company.founded),
      turnover: company.turnover.map(({ year, nis }) => ({ year, nis: number(nis) })),
      staff: company.staff.map(({ role, count }) => ({ role: he(role), count: Number(count) })),
      certificates: [company.certificates],
      projects: company.projects.map(({ customer, nis }) => ({ customer: he(customer), nis: number(nis) })),
    }).toEqual({
      foundedYear: example.foundedYear,
      turnover: example.turnover,
      staff: example.staff.map(({ role, count }) => ({ role, count })),
      certificates: example.certificates,
      projects: example.projects.map(({ customer, nis }) => ({ customer, nis })),
    });
  });
});

describe('answers', () => {
  it('name only tenders that were saved, and quote only what a triage quotes', () => {
    const quotes = triages.flatMap(({ conditions }) => Object.values(conditions).flatMap(({ items }) => items.map(({ quote }) => quote)));
    for (const { tenderIds, quote } of answers) {
      expect(tenderIds.every((id) => tenders.some((one) => one.id === id))).toBe(true);
      if (quote) expect(quotes).toContain(quote);
    }
  });

  it('about dates agree with the tenders', () => {
    const early = tenders.filter(({ judgment, closesAt }) => judgment.verdict === 'match' && closesAt < '2027-01-10').map(({ id }) => id);
    expect(answers.find(({ question }) => question.en.includes('9 January'))?.tenderIds.toSorted()).toEqual(early.toSorted());
  });
});
