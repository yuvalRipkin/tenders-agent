// The saved data is public, and is written into the page as it is. These tests check what must hold for it.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isBusinessType } from '../src/business-types.ts';
import { savedSource } from '../src/data/saved.ts';
import type { Text } from '../src/data/types.ts';

const FOLDER = 'src/data/saved';
const source = savedSource(0);
const { tenders } = await source.tenders();
const triages = [...(await source.triages()), await source.triage('4000626416', () => undefined)];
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
