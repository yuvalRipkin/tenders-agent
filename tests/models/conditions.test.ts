import { expect, it } from 'vitest';
import { statesCondition } from '../../src/models/conditions.ts';

it.each([
  'פיתוח מערכת. נדרש ניסיון קודם. לפחות 3 שנים.',
  'הניסיון הנדרש רב',
  'יש להגיש ערבות מכרז',
  'המחזור הכספי הנדרש הוא 5 מיליון ש"ח',
  'נדרשות הסמכות מתאימות',
  'נדרש סיווג ביטחוני שאין לעסק',
  'ותק של 5 שנים',
  'חובה לעמוד בתקן ISO 27001',
  'העסק לא עומד בתנאי הסף',
  'Requires 3 years of experience',
])('finds the condition in: %s', (reason) => {
  expect(statesCondition(reason)).toBe(true);
});

it.each([
  'מערכת לניהול ערבויות, שהעסק יודע לפתח',
  'העבודה מתאימה לניסיון של החברה במערכות מידע',
  'נדרשת מערכת שתהיה מותקנת בענן',
  'נדרשת תוכנית התערבות חינוכית',
  'נדרש איסוף ומחזור פסולת, ולא פיתוח תוכנה',
  'Web development and user experience design',
])('finds none in: %s', (reason) => {
  expect(statesCondition(reason)).toBe(false);
});
