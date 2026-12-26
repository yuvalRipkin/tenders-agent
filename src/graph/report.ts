import type { Tender } from '../source/tender.ts';
import type { ReportedChange, SyncRecord } from '../store/store.ts';
import { isBiddable } from './filter.ts';
import { plain } from '../text.ts';
import type { AgentStateValue, Decision, RunMetrics } from './state.ts';

export interface ReportEntry {
  tender: Tender;
  decision: Decision;
  /** The page of the tender could not be read, so nothing but the list was judged. */
  pageMissing?: boolean;
}

const ISRAEL_TIME = new Intl.DateTimeFormat('he-IL', {
  timeZone: 'Asia/Jerusalem',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

/**
 * Written by code and never by a model, so that no date, score or link can be made up.
 * Tenders that fit first, then the ones a person has to check, each by score. Then what changed in
 * tenders that an earlier report showed.
 */
export function renderReport(entries: readonly ReportEntry[], changes: readonly ReportedChange[] = []): string {
  const section = (title: string, verdict: ReportEntry['decision']['verdict']) => {
    const chosen = entries
      .filter((e) => e.decision.verdict === verdict)
      .sort((a, b) => b.decision.score - a.decision.score);
    return chosen.length === 0 ? [] : [`## ${title} (${chosen.length})`, ...chosen.map(renderEntry)];
  };
  return [
    ...section('מכרזים מתאימים', 'match'),
    ...section('כדאי לבדוק', 'unclear'),
    ...(changes.length === 0 ? [] : [`## עדכונים במכרזים שכבר דווחו (${changes.length})`, ...changes.map(renderChange)]),
  ].join('\n\n');
}

type SyncState = Pick<SyncRecord, 'startedAt' | 'error' | 'metrics'>;

/** What to tell the person after a run, also when it could not judge everything. */
export function renderResult(state: Pick<AgentStateValue, 'report'>, metrics: Partial<Pick<RunMetrics, 'undecided' | 'removed'>>, sync: SyncState | null): string {
  const { undecided = 0, removed } = metrics;
  const lines = [];
  if (undecided > 0) lines.push(`ההרצה לא הושלמה: ${undecided} מכרזים לא הוכרעו וייבדקו שוב בהרצה הבאה.`);
  if (state.report) lines.push(state.report);
  else if (lines.length === 0) lines.push('לא נמצאו מכרזים חדשים שמתאימים לפרופיל.');
  if (state.report && removed?.no_deadline) {
    lines.push(`מכרזים פתוחים בלי מועד אחרון להגשה: ${removed.no_deadline}. הסוכן לא בדק אותם.`);
  }
  if (sync) lines.push(renderSync(sync));
  return lines.join('\n\n');
}

/** How fresh the tenders of a report are. */
function renderSync(sync: SyncState): string {
  const lines = [];
  if (sync.error || !sync.metrics?.complete) {
    lines.push('הקריאה האחרונה מהאתר לא הושלמה, וייתכן שחסרים מכרזים או עדכונים.');
  }
  lines.push(`המכרזים נקראו מהאתר ב-${ISRAEL_TIME.format(new Date(sync.startedAt))}.`);
  return lines.join('\n\n');
}

const deadlineOf = ({ deadline }: Pick<Tender, 'deadline'>) =>
  deadline ? ISRAEL_TIME.format(new Date(deadline)) : 'לא צוין';

function renderChange({ tender, before }: ReportedChange): string {
  const lines = [`### ${plain(tender.title)}`, `- מפרסם: ${plain(tender.publisher)}`];
  if (!isBiddable(tender)) {
    lines.push(`- אינו מופיע עוד כפתוח להגשה, אף שהמועד האחרון שדווח היה ${deadlineOf(before)}`);
  } else {
    if (!isBiddable(before)) lines.push('- נפתח שוב להגשה');
    const changed = tender.deadline !== before.deadline;
    lines.push(`- מועד אחרון להגשה: ${deadlineOf(tender)}${changed ? ` (קודם: ${deadlineOf(before)})` : ''}`);
  }
  return [...lines, `- [לעמוד הרשמי](${tender.url})`].join('\n');
}

export interface ReminderEntry {
  tender: Tender;
  /** False when the report only said that it is worth a check. */
  fits: boolean;
  /** Days on the calendar in Israel until the deadline. */
  daysLeft: number;
  /** The deadline of an earlier reminder, when it was another one. */
  before: string | null;
}

/** So that a full reminder fits in one message of Telegram. */
export const MOST_REMINDERS = 8;

/** Tenders of earlier reports that close soon. `sync` tells how fresh the deadlines are. */
export function renderReminder(entries: readonly ReminderEntry[], sync: SyncState | null): string {
  const count = entries.length === 1 ? 'מכרז אחד נסגר' : `${entries.length} מכרזים נסגרים`;
  return [
    `## תזכורת: ${count} בקרוב`,
    ...entries.map(({ tender, fits, daysLeft, before }) =>
      [
        `### ${plain(shorten(tender.title, 110))}`,
        `- נסגר ${inDays(daysLeft)}: ${deadlineOf(tender)}`,
        ...(before ? [`- המועד השתנה מאז התזכורת הקודמת. קודם: ${deadlineOf({ deadline: before })}`] : []),
        `- מפרסם: ${plain(shorten(tender.publisher, 50))}${fits ? '' : '. סומן בדוח: כדאי לבדוק'}`,
        `- [לעמוד הרשמי](${tender.url})`,
      ].join('\n'),
    ),
    ...(sync ? [renderSync(sync)] : []),
  ].join('\n\n');
}

function inDays(days: number): string {
  return ['היום', 'מחר', 'בעוד יומיים'][days] ?? `בעוד ${days} ימים`;
}

function shorten(text: string, length: number): string {
  const characters = Array.from(text);
  return characters.length <= length ? text : `${characters.slice(0, length - 1).join('')}…`;
}

function renderEntry({ tender, decision, pageMissing }: ReportEntry): string {
  return [
    `### ${plain(tender.title)}`,
    `- מפרסם: ${plain(tender.publisher)}`,
    `- מועד אחרון להגשה: ${deadlineOf(tender)}`,
    `- התאמה: ${decision.score} מתוך 100`,
    `- הערכת המודל, לא מתוך מסמכי המכרז: ${plain(decision.reason)}`,
    ...(pageMissing ? ['- עמוד המכרז לא נפתח גם בניסיון חוזר, ולכן ההערכה מבוססת רק על הרשימה באתר.'] : []),
    `- [לעמוד הרשמי](${tender.url})`,
  ].join('\n');
}
