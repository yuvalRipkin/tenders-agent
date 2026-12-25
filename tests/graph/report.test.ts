import { expect, it } from 'vitest';
import type { ReportEntry } from '../../src/graph/models.ts';
import { renderReport } from '../../src/graph/report.ts';
import type { Decision } from '../../src/graph/state.ts';
import { tender } from '../helpers/tenders.ts';

const entry = (number: string, decision: Partial<Decision>, title = `מכרז ${number}`): ReportEntry => ({
  tender: tender(number, { title }),
  decision: {
    publicationNumber: number, verdict: 'match', score: 70, confidence: 0.8, reason: 'סיבה', decidedBy: 'evaluate', ...decision,
  },
});

it('shows the deadline in Israel, the score, the reason and the official page of each tender', () => {
  expect(renderReport([entry('1', {})])).toBe(`## מכרזים מתאימים (1)

### מכרז 1
- מפרסם: משרד לדוגמה
- מועד אחרון להגשה: 31.01.2027, 12:00
- התאמה: 70 מתוך 100
- הערכת המודל, לא מתוך מסמכי המכרז: סיבה
- [לעמוד הרשמי](https://mr.gov.il/ilgstorefront/he/p/1)`);
});

it('puts the best match first, and unclear tenders under their own heading', () => {
  const report = renderReport([
    entry('1', { verdict: 'unclear', score: 99 }),
    entry('2', { score: 60 }),
    entry('3', { score: 90 }),
  ]);
  expect(report.match(/^##.*$/gm)).toEqual([
    '## מכרזים מתאימים (2)', '### מכרז 3', '### מכרז 2', '## כדאי לבדוק (1)', '### מכרז 1',
  ]);
});

it('lets no other link or heading in through a title or a reason', () => {
  const report = renderReport([
    entry('1', { reason: 'טוב\n## כותרת [כאן](https://evil.example/x)' }, 'מכרז www.evil.example <b> _https://evil.example/x ftp://evil.example a@evil.example ASP.NET'),
  ]);
  expect(report).not.toContain('evil.example');
  expect(report).toContain('ASP.NET');
  expect(report.match(/(?<!\\)\]\(/g)).toHaveLength(1);
  expect(report.match(/^#+ /gm)).toEqual(['## ', '### ']);
});
