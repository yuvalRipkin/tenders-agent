import { expect, it } from 'vitest';
import { dropConditions } from '../../src/models/conditions.ts';

it.each([
  'נדרש ניסיון של 3 שנים',
  'והניסיון הנדרש רב',
  'יש להגיש ערבות מכרז',
  'מחזור שנתי של מיליון ש"ח',
  'דרוש סיווג ביטחוני',
  'נדרש תקן ISO 27001',
  'Requires 3 years of experience',
])('drops %s', (sentence) => {
  expect(dropConditions(`פיתוח מערכת. ${sentence}`, '')).toEqual({ text: 'פיתוח מערכת.', dropped: [sentence] });
});

it.each(['המערכת מותקנת בענן', 'תוכנית התערבות חינוכית', 'איסוף ומחזור פסולת', 'פיתוח ב-ASP.NET. מתאים לעסק'])(
  'keeps %s',
  (reason) => {
    expect(dropConditions(reason, '')).toEqual({ text: reason, dropped: [] });
  },
);

it('keeps a word that the tender itself uses', () => {
  expect(dropConditions('מערכת לניהול ערבויות', 'פיתוח מערכת ערבויות').dropped).toEqual([]);
});
