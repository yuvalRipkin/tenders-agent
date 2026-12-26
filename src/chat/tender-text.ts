// Shows what a triage found, under the words of the adviser. Written by code from the saved triage.
import { formatIsraelTime } from '../israel-time.ts';
import type { SavedMatch } from '../store/matches.ts';
import type { Tender } from '../tender/tender.ts';
import { outsideText, plain, shorten } from '../text.ts';
import { showDay, type Found, type FoundList, type Reading } from './readings.ts';
import type { Language } from './text.ts';

/** What a question about certain tenders is about. */
export type Topic = 'general' | 'conditions' | 'compare' | 'dates' | 'papers' | 'scoring' | 'risks';

export interface AboutTender {
  tender: Tender;
  reading: Reading | null;
  match: SavedMatch | undefined;
}

const TEXTS = {
  he: {
    notMet: 'לא מתקיים', unknown: 'לא ידוע', met: 'מתקיים', dates: 'מועדים במסמכים', papers: 'לצרף להצעה', scoring: 'איך נבחרת ההצעה', risks: 'סיכונים',
    missing: 'חסר', careful: 'שימו לב', gaps: 'לבדוק במסמכים', more: (count: number) => `ועוד ${count}`, noneFound: 'לא נמצא במסמכים שנקראו. זה לא אומר שאין.', notLooked: 'הטריאז של המכרז הזה לא חיפש את זה.',
    fit: 'התאמה', closes: 'מועד אחרון', conditions: 'תנאי סף', papersRow: 'ניירות להצעה', mainRisk: 'סיכון עיקרי',
    counts: (notMet: number, unknown: number, met: number) => `${notMet} לא מתקיימים, ${unknown} לא ידועים, ${met} מתקיימים`,
    notRead: 'המסמכים לא נקראו', of: 'מתוך 100', none: 'לא ידוע',
    notJudged: 'לא נבדקה', source: 'הסיכומים הם הערכה מתוך המסמכים. לפני הגשה יש לבדוק בעמוד הרשמי.', about: 'על', outdated: 'הטריאז נעשה לפני שפרטי החברה השתנו.',
  },
  en: {
    notMet: 'Not met', unknown: 'Not known', met: 'Met', dates: 'Dates in the documents', papers: 'To submit with the offer', scoring: 'How offers are scored', risks: 'Risks',
    missing: 'Missing', careful: 'Careful', gaps: 'Check in the documents', more: (count: number) => `And ${count} more`, noneFound: 'Not found in the documents that were read. That does not mean that there is none.', notLooked: 'The triage of this tender did not look for this.',
    fit: 'Fit', closes: 'Deadline', conditions: 'Conditions', papersRow: 'Papers for the offer', mainRisk: 'Main risk',
    counts: (notMet: number, unknown: number, met: number) => `${notMet} not met, ${unknown} not known, ${met} met`,
    notRead: 'Documents not read', of: 'out of 100', none: 'Not known',
    notJudged: 'Not judged', source: 'The summaries are an assessment of the documents. Check the official page before you submit.', about: 'About', outdated: 'The triage was done before the facts of the company changed.',
  },
};

const MOST_SHOWN = 6;
const shown = (text: string, most = 300) => plain(outsideText(text, most));
/** With a full stop, when something comes after it. */
const sentence = (text: string, hasMore: unknown) => (hasMore && !/[.!?…]$/.test(text) ? `${text}.` : text);

function lines({ total, items }: FoundList, language: Language): string[] {
  const t = TEXTS[language];
  const line = ({ text, place, missing, when, note }: Found) =>
    `- ${when ? `${showDay(when, language)}: ` : ''}${sentence(shown(text), missing || note)}${missing ? ` ${t.missing}: ${sentence(shown(missing), true)}` : ''}${note ? ` ${t.careful}: ${note}.` : ''} (${shown(place, 100)})`;
  const few = items.slice(0, MOST_SHOWN);
  return [...few.map(line), ...(total > few.length ? [`- ${t.more(total - few.length)}`] : [])];
}

/** The part of the triage that the question is about. */
export function renderEvidence(reading: Reading, topic: Topic, language: Language): string[] {
  const t = TEXTS[language];
  const section = (title: string, list: FoundList | null) => (list && list.total > 0 ? [`### ${title} (${list.total})\n${lines(list, language).join('\n')}`] : []);
  if (topic === 'general' || topic === 'compare') return [];
  const list = topic === 'conditions' ? null : reading[topic];
  const found = topic === 'conditions'
    ? [...section(t.notMet, reading.notMet), ...section(t.unknown, reading.unknown), ...section(t.met, reading.met)]
    : list === null ? [t.notLooked] : section(t[topic], list);
  const gaps = reading.gaps.length > 0 ? [`### ${t.gaps}\n${reading.gaps.slice(0, MOST_SHOWN).map((one) => `- ${shown(one)}`).join('\n')}`] : [];
  return [...(found.length > 0 ? found : [t.noneFound]), ...gaps, ...(topic === 'conditions' && reading.isOutdated ? [t.outdated] : []), t.source];
}

/** A table with a column for each tender. Everything in it comes from the saved data. */
export function renderComparison(tenders: readonly AboutTender[], language: Language): string {
  const t = TEXTS[language];
  // The mark between cells must not come from a title.
  const cell = (text: string, most = 160) => shown(text, most).replace(/\|/g, '/');
  const count = (list: FoundList | null) => list?.total ?? 0;
  const row = (name: string, of: (one: AboutTender) => string) => `| ${[name, ...tenders.map(of)].join(' | ')} |`;
  const read = (of: (reading: Reading) => string | undefined) => ({ reading }: AboutTender) => (reading ? of(reading) ?? t.none : t.notRead);
  return [
    row(' ', ({ tender }) => `[${cell(tender.title, 70)}](${tender.url})`),
    `|${' --- |'.repeat(tenders.length + 1)}`,
    row(t.fit, ({ match }) => (match ? `${match.score} ${t.of}` : t.notJudged)),
    row(t.closes, ({ tender }) => (tender.deadline ? formatIsraelTime(tender.deadline, language) : t.none)),
    row(t.conditions, read((r) => (r.notMet ? t.counts(count(r.notMet), count(r.unknown), count(r.met)) : undefined))),
    row(t.scoring, read((r) => r.scoring?.items[0] && cell(r.scoring.items[0].text))),
    row(t.papersRow, read((r) => (r.papers ? String(r.papers.total) : undefined))),
    row(t.mainRisk, read((r) => r.risks?.items[0] && cell(r.risks.items[0].text))),
  ].join('\n');
}

/** For a tender that the last answer showed already. */
export const renderAbout = (tenders: readonly Tender[], language: Language) =>
  `${TEXTS[language].about}:\n${tenders.map(({ title, url }) => `- [${plain(shorten(title, 90))}](${url})`).join('\n')}`;
