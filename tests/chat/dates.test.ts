import { describe, expect, it } from 'vitest';
import { statesTime } from '../../src/chat/dates.ts';

describe('statesTime', () => {
  it.each([
    'נסגר ב-31/12', '31.12.2026', '31-12-2026', '2026-12-31', '30 בדצמבר 2026', 'עד סוף ינואר', 'מחר ב-12:00', 'ביום שלישי', 'בעוד שלושה ימים', 'תוך שבוע',
    'December 30', '30 Dec', '30th of dec', 'closes in May', 'tomorrow at 12:00', 'by 5 pm', 'on Tuesday', 'within the next two days', 'in 3 weeks',
  ])('finds %s', (text) => { expect(statesTime(text)).toBe(true); });

  it.each([
    'שני מכרזים מתאימים.', 'מוקד 24/7', 'יש 3-5 מכרזים כאלה', 'מכרז 4000626416 עוסק בסייבר', 'השירות הראשון ברשימה', 'ניהול ימי עיון', 'מאינטגרציה ועד תחזוקה',
    'It may fit you.', 'Two of 226 tenders fit.', 'Both are about software in schools.', 'Fit: 85/100',
  ])('leaves %s', (text) => { expect(statesTime(text)).toBe(false); });
});
