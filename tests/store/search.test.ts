import { expect, it } from 'vitest';
import { titleMatches } from '../../src/store/search.ts';

it.each([
  ['מערכות מידע', 'למתן שירותי תחזוקה למערכת מידע', true],
  ['פיתוח תוכנה', 'שירותי תוכנה, ייעוץ ופיתוח', true],
  ['יועצים', 'בחירת יועץ למשרד', true],
  ['סייבר', 'תיחור לקבלת שירותי תגובה לאירועי סייבר (IR)', true],
  ['ייעוץ וליווי', 'שירותי ליווי וייעוץ', true],
  ['למערכות', 'תחזוקת מערכת', true],
  ['IT', 'שירותי IT למשרד', true],
  ['it', 'Digital services', false],
  ['סייבר ענן', 'שירותי סייבר', false],
  ['ענן', 'מעבר לעננים', true],
  ['רשת', 'הפרשת כספים', false],
  ['.*', 'שירותי סייבר', false],
  ['', 'שירותי סייבר', false],
])('a search for "%s" and the title "%s": %s', (query, title, found) => {
  expect(titleMatches(title, query)).toBe(found);
});
