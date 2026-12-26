import type { DayCheck, DayResult } from '../store/days.ts';
import { unescapeMarkdown } from '../text.ts';

/** Telegram allows 4,096. */
const MAX_LENGTH = 4_000;
/** Of one line. Counted in code points, which can be two characters each. */
const LONG_LINE = /.{1,1900}/gu;
const OFFICIAL_LINK = /^- \[((?:\\.|[^\]\\])*)\]\((https:\/\/mr\.gov\.il\/[^\s()]+)\)$/;

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/**
 * Telegram makes links of names such as `example.com`, `@name` and `/command` by itself. An invisible
 * word joiner breaks them, so that text from a page or a model holds nothing to tap.
 */
const withoutLinks = (text: string) =>
  text.replace(/(?<=[\p{L}\p{N}_-])\.(?=\p{L})|[@/#$](?=[\p{L}\p{N}_])/gu, '$&\u2060');

interface Piece {
  html: string;
  /** Without tags, because that is what Telegram counts. */
  length: number;
}

function renderLine(line: string): Piece[] {
  const link = OFFICIAL_LINK.exec(line);
  if (link) {
    const [, words = '', url = ''] = link;
    const label = withoutLinks(unescapeMarkdown(words));
    return [{ html: `<a href="${escape(url)}">${escape(label)}</a>`, length: label.length }];
  }
  const heading = /^#{2,3} (.*)$/.exec(line);
  const text = withoutLinks(unescapeMarkdown(heading?.[1] ?? line.replace(/^- /, '• ')));
  return (text.match(LONG_LINE) ?? ['']).map((part) => ({
    html: heading ? `<b>${escape(part)}</b>` : escape(part),
    length: part.length,
  }));
}

/** A table as a list, because Telegram has no tables. The first line names what is compared. */
function renderTable([names = '', , ...rows]: readonly string[]): Piece[] {
  const cellsOf = (line: string) => line.replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim());
  const [, ...compared] = cellsOf(names);
  const named = compared.map((cell, i) => {
    const [, title = cell, url] = /^\[((?:\\.|[^\]\\])*)\]\((https:\/\/mr\.gov\.il\/[^\s()]+)\)$/.exec(cell) ?? [];
    const text = withoutLinks(`${i + 1}. ${unescapeMarkdown(title)}`);
    return { html: url ? `<a href="${escape(url)}">${escape(text)}</a>` : escape(text), length: text.length };
  });
  return [
    ...named,
    ...rows.map(cellsOf).flatMap(([name = '', ...cells]) => [...renderLine(`### ${name}`), ...cells.flatMap((cell, i) => renderLine(`${i + 1}. ${cell}`))]),
  ];
}

const join = (pieces: readonly Piece[], glue: string): Piece => ({
  html: pieces.map((p) => p.html).join(glue),
  length: pieces.reduce((sum, p) => sum + p.length + glue.length, 0),
});

/**
 * Turns the Markdown that `renderReport` writes into messages of Telegram's HTML. Only the official
 * page becomes a link: all other text is escaped. A tender is split between messages only when it is
 * too long for one.
 */
export function toMessages(markdown: string): string[] {
  const messages: string[] = [];
  let current: Piece = { html: '', length: 0 };
  const add = (piece: Piece, glue: string) => {
    if (current.html && current.length + glue.length + piece.length > MAX_LENGTH) {
      messages.push(current.html);
      current = piece;
    } else {
      current = current.html ? join([current, piece], glue) : piece;
    }
  };
  for (const block of markdown.split('\n\n')) {
    const lines = block.startsWith('| ') ? renderTable(block.split('\n')) : block.split('\n').flatMap(renderLine);
    const whole = join(lines, '\n');
    if (whole.length <= MAX_LENGTH) add(whole, '\n\n');
    else lines.forEach((line, i) => add(line, i === 0 ? '\n\n' : '\n'));
  }
  if (current.html) messages.push(current.html);
  return messages;
}

const forBusiness = (name: string | null) => (name ? ` עבור ${escape(name)}` : '');

/** Goes out before anyone approved the report, so it holds only a number, and the name of the business when there are several. */
export function readyNotice(tenders: number, business: string | null = null): string {
  const of = forBusiness(business);
  if (tenders === 0) return `ההרצה${of} לא הספיקה להכריע על כל המכרזים, ואין בה מכרזים לדווח. לשלוח את הפרטים לכאן?`;
  return `דוח מכרזים חדש${of} מוכן, ובו ${tenders === 1 ? 'מכרז אחד' : `${tenders} מכרזים`}. לשלוח אותו לכאן?`;
}

/** Goes out before anyone approved the reminder, so it holds only what `readyNotice` does. */
export function reminderNotice(tenders: number, business: string | null = null): string {
  return `${business ? `${escape(business)}: ` : ''}${tenders === 1 ? 'מכרז אחד מדוח שאישרת נסגר' : `${tenders} מכרזים מדוחות שאישרת נסגרים`} בקרוב. לשלוח תזכורת לכאן?`;
}

const REASONS: Record<Exclude<DayResult, 'ok'>, string> = {
  missed: 'לא הייתה קריאה מהאתר ולא הרצה. ייתכן שהשרת היה כבוי או לא מחובר לרשת.',
  sync_failed: 'הקריאה מ-mr.gov.il נכשלה, ולכן לא הייתה הרצה.',
  not_started: 'הקריאה מהאתר הסתיימה, אבל ההרצה לא התחילה.',
  run_failed: 'ההרצה נכשלה, ולא תופעל שוב מעצמה.',
  stopped: 'העבודה נעצרה באמצע, למשל כי השרת או התוכנה כבו.',
};
const MOST_DAYS = 10;

/** Goes out without approval too. `revision` is the full id of a commit. */
export function updateFailedText(revision: string): string {
  if (!/^[0-9a-f]{40,64}$/.test(revision)) throw new Error('Not the id of a commit');
  return [
    '<b>עדכון של סוכן המכרזים נכשל</b>',
    'הגרסה החדשה לא עלתה, והגרסה הקודמת ממשיכה לעבוד.',
    `<a href="https://github.com/yuvalRipkin/tenders-agent/commit/${revision}">הגרסה שנכשלה</a>`,
  ].join('\n');
}

/**
 * The one message that goes out without approval (see SECURITY.md). Every word is written here: only
 * the dates, the names of the businesses and the choice of a sentence depend on what happened, never
 * text of an error or a page.
 */
export function alertText(problems: readonly DayCheck[], nameOf: (profileId: string) => string | null = () => null): string {
  const lines = problems.slice(-MOST_DAYS).flatMap(({ day, result, failed = [] }) => {
    if (result === 'ok') return [];
    const names = failed.flatMap((id) => nameOf(id) ?? []);
    return [`${day.split('-').reverse().join('/')}${names.length > 0 ? ` (${escape(names.join(', '))})` : ''}: ${REASONS[result]}`];
  });
  const more = problems.length - MOST_DAYS;
  return [
    '<b>תקלה בסוכן המכרזים</b>',
    ...lines,
    ...(more > 0 ? [`ועוד ${more} ימים לפני כן.`] : []),
    'מה לעשות: DEPLOY.md, בפרק Reports and failed runs.',
  ].join('\n');
}
