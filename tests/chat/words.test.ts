import { describe, expect, it } from 'vitest';
import { onlyGrounded } from '../../src/chat/grounded.ts';
import { findByWords, isOnlyAbout, nameByNumber, withWords } from '../../src/chat/recognise.ts';
import { tender } from '../helpers/tenders.ts';

const TENDERS = [
  tender('10001', { title: 'שירותי ייעוץ בתחום הסייבר' }), tender('10002', { title: 'שירותי ייעוץ בתחום הסייבר למשרד האוצר' }),
  tender('10003', { title: 'מערכת לניהול תורים' }), tender('10004', { title: 'קניית מדפסות' }), tender('10005', { title: 'ניקיון משרדים' }),
];

describe('a title in a message', () => {
  it('becomes the number of its tender, also in another language, and the longest title wins', () => {
    const also = new Map([['10003', ['A system for managing queues']]]);
    expect(nameByNumber('להשוות בין "שירותי ייעוץ בתחום הסייבר למשרד האוצר" ובין מערכת לניהול תורים', TENDERS, also).numbers).toEqual(['10002', '10003']);
    expect(nameByNumber('Is A System for managing, queues good?', TENDERS, also)).toMatchObject({ message: 'Is 10003 good?', numbers: ['10003'] });
  });

  it('is left alone when it is too short to be sure, or only a part of a title', () => {
    expect(nameByNumber('יש קניית מדפסות?', TENDERS).message).toBe('יש קניית מדפסות?');
    expect(nameByNumber('יש שירותי ייעוץ?', TENDERS).numbers).toEqual([]);
  });
});

it('gives the words of the person back to what is saved', () => {
  const { copied } = nameByNumber('We built מערכת לניהול תורים in 2024', TENDERS);
  expect(withWords({ projects: [{ number: null, item: { description: '10003', fromYear: 2024 } }] }, copied)).toEqual({ projects: [{ number: null, item: { description: 'מערכת לניהול תורים', fromYear: 2024 } }] });
});

it('knows whether a sentence is about one tender and not about another', () => {
  const [cyber, queues] = [[TENDERS[0]!], [TENDERS[2]!]];
  expect(isOnlyAbout('במכרז הסייבר נדרש מחזור', cyber, queues)).toBe(true);
  expect(isOnlyAbout('במכרז התורים נדרש מחזור', cyber, queues)).toBe(false);
  expect(isOnlyAbout('בשניהם, הסייבר והתורים, נדרש מחזור', cyber, queues)).toBe(false);
  expect(isOnlyAbout('נדרש מחזור', cyber, queues)).toBe(false);
});

describe('a tender in a few words', () => {
  it.each([
    ['מכרז התורים', ['10003']], ['היעוץ בסייבר של האוצר', ['10002']], ['הייעוץ בסייבר', ['10001', '10002']],
    ['אוטובוסים', []], ['', []], ['של', []],
  ])('is found, or nothing is: %s', (words, numbers) => {
    expect(findByWords(words, TENDERS)).toEqual(numbers);
  });
});

describe('the words of the adviser', () => {
  const facts = '{"turnover":3600000,"closes":"2027-01-18T12:00","share":"40%"}';
  const check = (text: string, more: Partial<Parameters<typeof onlyGrounded>[2]> = {}) => onlyGrounded(text, facts, { isTomorrow: false, mayDemand: () => true, ...more });

  it.each([
    'The turnover was 3.6 million.', 'It was 3,600,000.', 'It closes on 18/01/2027.', 'נסגר ב-18.1.', 'Quality is 40% of it.', 'No number at all.',
  ])('stay when the facts have each number: %s', (text) => { expect(check(text)).toBe(text); });

  it.each(['It was 4 million.', 'It closes on 19/01/2027.', 'It closes tomorrow.', 'נסגר מחר.'])('go when they do not: %s', (text) => {
    expect(check(`Good. ${text}`)).toBe('Good.');
  });

  it('may say tomorrow on the day before, and no condition when nobody read the documents', () => {
    expect(check('It closes tomorrow.', { isTomorrow: true })).toBe('It closes tomorrow.');
    expect(check('You need a certificate at least. Nobody read the documents.', { mayDemand: () => false })).toBe('Nobody read the documents.');
  });
});
