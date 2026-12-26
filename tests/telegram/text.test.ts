import { describe, expect, it } from 'vitest';
import { renderAbout } from '../../src/chat/tender-text.ts';
import { renderReport } from '../../src/graph/report.ts';
import { alertText, readyNotice, toMessages, updateFailedText } from '../../src/telegram/text.ts';
import { tender } from '../helpers/tenders.ts';

const entry = (number: string, title: string, reason = 'סיבה') => ({
  tender: tender(number, { title }),
  decision: { publicationNumber: number, verdict: 'match' as const, score: 80, confidence: 1, reason, decidedBy: 'evaluate' as const, seen: '' },
});
const visible = (html: string) => html.replace(/<[^>]+>/g, '').replace(/&\w+;/g, '.');

describe('toMessages', () => {
  it('shows a report as Telegram text, where only the official page is a link', () => {
    const [message, ...more] = toMessages(renderReport([entry('123', 'מערכת <b>*א*</b> & [לחצו](x)')]));
    expect(more).toEqual([]);
    expect(message).toContain('<b>מכרזים מתאימים (1)</b>');
    expect(message).toContain('<b>מערכת &lt;b&gt;*א*&lt;/\u2060b&gt; &amp; [לחצו](x)</b>');
    expect(message).toContain('• התאמה: 80 מתוך 100');
    expect(message?.match(/<a href="[^"]*">/g)).toEqual(['<a href="https://mr.gov.il/ilgstorefront/he/p/123">']);
  });

  it('leaves nothing in a title or reason that Telegram would make a link of', () => {
    const [message = ''] = toMessages(renderReport([entry('1', 'evil-site.com/login @fake_bot /start t.me/x', 'ראו אתר.קום')]));
    const text = message.replace(/<[^>]+>/g, '');
    expect(text).not.toMatch(/\.\p{L}|[@/#$][\p{L}\p{N}_]/u);
    expect(text.replaceAll('\u2060', '')).toContain('evil-site.com/login @fake_bot /start t.me/x');
  });

  it('shows a table as a list, because Telegram has none', () => {
    const [message] = toMessages('Take B.\n\n|   | [A \\<b\\>](https://mr.gov.il/ilgstorefront/he/p/1) | [B](https://mr.gov.il/ilgstorefront/he/p/2) |\n| --- | --- | --- |\n| Fit | 90 | 80 |');
    expect(visible(message!).split('\n').filter(Boolean)).toHaveLength(6);
    expect(message).toContain('<a href="https://mr.gov.il/ilgstorefront/he/p/2">2. B</a>');
    expect(message).toContain('<b>Fit</b>');
    expect(message).not.toMatch(/\||---/);
  });

  it('links to a tender by its title', () => {
    const text = renderAbout([tender('1', { title: 'מערכת [א] *ב*' })], 'he');
    expect(toMessages(text)[0]).toContain('<a href="https://mr.gov.il/ilgstorefront/he/p/1">מערכת [א] *ב*</a>');
  });

  it('splits a long report between tenders, and loses none', () => {
    const numbers = Array.from({ length: 40 }, (_, i) => String(1000 + i));
    const messages = toMessages(renderReport(numbers.map((n) => entry(n, `מכרז ${n}`, 'מילה '.repeat(40)))));
    expect(messages.length).toBeGreaterThan(1);
    for (const message of messages) {
      expect(visible(message).length).toBeLessThanOrEqual(4_096);
      expect(message.match(/<a /g)?.length).toBe(message.match(/התאמה:/g)?.length);
    }
    expect([...messages.join('').matchAll(/\/p\/(\d+)"/g)].map((m) => m[1])).toEqual(numbers);
  });

  it('splits one tender that is too long for a message, also with emoji', () => {
    const messages = toMessages(renderReport([entry('1', 'מכרז', '😀&'.repeat(5_000))]));
    expect(messages.length).toBeGreaterThan(3);
    expect(messages.every((m) => visible(m).length <= 4_096)).toBe(true);
    expect(messages.join('').match(/😀/gu)).toHaveLength(5_000);
  });
});

it('announces a report with nothing but its size', () => {
  expect(readyNotice(3)).toBe('דוח מכרזים חדש מוכן, ובו 3 מכרזים. לשלוח אותו לכאן?');
  expect(readyNotice(1)).toContain('מכרז אחד');
});

it('names each bad day in an alert, and only the last ones after a long time off', () => {
  expect(alertText([{ day: '2026-12-26', result: 'run_failed' }])).toMatch(/26\/12\/2026: ההרצה נכשלה/);
  const several = alertText([{ day: '2026-12-26', result: 'run_failed', failed: ['a', 'b'] }], (id) => ({ a: 'בנייה', b: 'הדרכה' })[id] ?? null);
  expect(several).toContain('26/12/2026 (בנייה, הדרכה): ההרצה נכשלה');
  const days = Array.from({ length: 31 }, (_, i) => ({ day: `2027-01-${String(i + 1).padStart(2, '0')}`, result: 'missed' as const }));
  const text = alertText(days);
  expect(text.match(/\/2027/g)).toHaveLength(10);
  expect(text).toContain('31/01/2027');
  expect(text).toContain('ועוד 21 ימים');
});

describe('updateFailedText', () => {
  it.each([40, 64])('links to a commit with an id of %i letters', (length) => {
    expect(updateFailedText('a'.repeat(length))).toContain(`/commit/${'a'.repeat(length)}">`);
  });

  it('takes nothing else', () => {
    expect(() => updateFailedText('<b>')).toThrow(/Not the id/);
  });
});
