const MONTHS_HE = 'ינואר|פברואר|מרץ|מרס|אפריל|מאי|יוני|יולי|אוגוסט|ספטמבר|אוקטובר|נובמבר|דצמבר';
const DAYS_HE = 'ראשון|שני|שלישי|רביעי|חמישי|שישי';
const UNITS_HE = 'שעה|שעות|שעתיים|יום|ימים|יומיים|שבוע|שבועות|שבועיים|חודש|חודשים|חודשיים';
const SHORT_EN = 'jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec';
/** Hebrew words as whole words, with prefixes such as ב or ה before them. */
const hebrew = (words: string) => new RegExp(`(?<![א-ת])[ושהבלכמ]{0,3}(?:${words})(?![א-ת])`);

const TIMES = [
  /\d{4}-\d{1,2}-\d{1,2}/,
  // 31/12, 31.12.2026 and 31-12-2026. "24/7" is no date, "3-5" is a range, and a part of a longer number is neither.
  /(?<![\d./])(?!24\/7(?!\d))(?:0?[1-9]|[12]\d|3[01])[./](?:0?[1-9]|1[0-2])(?!\d)/,
  /(?<!\d)\d{1,2}-\d{1,2}-(?:\d{4}|\d{2})(?!\d)/,
  /(?<!\d)(?:[01]?\d|2[0-3]):[0-5]\d(?!\d)/,
  hebrew(`${MONTHS_HE}|היום|מחר|מחרתיים|אתמול|הערב|יום (?:${DAYS_HE}|שבת)`),
  hebrew(`(?:בעוד|תוך) (?:[^\\s.]+ ){0,3}(?:${UNITS_HE})`),
  // "May" and "March" are also other words, so those count only as names.
  /\b(?:January|February|April|June|July|August|September|October|November|December)\b/i,
  /\b(?:May|March)\b/,
  new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?(?: of)? (?:${SHORT_EN}|march)\\b|\\b(?:${SHORT_EN}|march)\\.? \\d`, 'i'),
  /\b(?:today|tonight|tomorrow|yesterday|noon|midnight|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b/i,
  /\b\d{1,2} ?[ap]\.?m\b/i,
  /\b(?:in|within) (?:[^\s.]+ ){0,3}(?:hours?|days?|weeks?|months?)\b/i,
];

/**
 * True when the words of a model seem to say when something happens. A title that it read can hold a
 * false deadline, so dates and times are shown only from the database. This looks for known forms, so
 * it can miss one that is worded another way.
 */
export function statesTime(text: string): boolean {
  return TIMES.some((pattern) => pattern.test(text));
}
