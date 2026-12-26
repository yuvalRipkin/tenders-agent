// The site prints local dates with no time zone. We read them as Israel time.
const ISRAEL_CLOCK = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Jerusalem',
  hourCycle: 'h23',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
});

function israelOffsetMs(instant: number): number {
  const parts = Object.fromEntries(
    ISRAEL_CLOCK.formatToParts(instant).map((p) => [p.type, Number(p.value)]),
  ) as Record<'year' | 'month' | 'day' | 'hour' | 'minute', number>;
  const wallClock = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
  return wallClock - instant;
}

function utcMs(year: number, month: number, day: number, hour = 0, minute = 0): number | null {
  const ms = Date.UTC(year, month - 1, day, hour, minute);
  const d = new Date(ms);
  // Date.UTC rolls 31/02 over to March. Reject it instead.
  const valid =
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day &&
    d.getUTCHours() === hour &&
    d.getUTCMinutes() === minute;
  return valid ? ms : null;
}

const ISRAEL_DATE = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', dateStyle: 'short' });

/** The calendar date in Israel at this instant, `YYYY-MM-DD`. */
export function israelDate(at: Date): string {
  return ISRAEL_DATE.format(at);
}

const forPeople = (locale: string) =>
  new Intl.DateTimeFormat(locale, {
    timeZone: 'Asia/Jerusalem', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
const FOR_PEOPLE = { he: forPeople('he-IL'), en: forPeople('en-GB') };

/** A UTC instant as a date and time in Israel, for a person to read. */
export const formatIsraelTime = (instant: string, language: 'he' | 'en') => FOR_PEOPLE[language].format(new Date(instant));

/** The hour on the clock in Israel at this instant, 0 to 23. */
export function israelHour(at: Date): number {
  return Number(ISRAEL_CLOCK.formatToParts(at).find((p) => p.type === 'hour')?.value);
}

const ISRAEL_TIME = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit' });

/** The time on the clock in Israel at this instant, `HH:MM`. */
export function israelClock(at: Date): string {
  return ISRAEL_TIME.format(at);
}

/** How many times midnight passes in Israel between two instants. A day there can have 23 or 25 hours. */
export function israelDaysBetween(from: Date, to: Date): number {
  return (Date.parse(israelDate(to)) - Date.parse(israelDate(from))) / (24 * 60 * 60_000);
}

/** `24/12/2026` to `2026-12-24`. Null when the text is not a real date. */
export function parseIsraelDate(text: string): string | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text.trim());
  if (!m) return null;
  const ms = utcMs(Number(m[3]), Number(m[2]), Number(m[1]));
  return ms === null ? null : new Date(ms).toISOString().slice(0, 10);
}

/** `31/01/2027 12:00` or `14/01/2027 ,12:00` to a UTC instant. Null when it is not a real time. */
export function parseIsraelDateTime(text: string): string | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})[\s,]+(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!m) return null;
  const wallClock = utcMs(Number(m[3]), Number(m[2]), Number(m[1]), Number(m[4]), Number(m[5]));
  if (wallClock === null) return null;
  // The offset depends on the instant, so correct the first guess once.
  const guess = wallClock - israelOffsetMs(wallClock);
  return new Date(wallClock - israelOffsetMs(guess)).toISOString();
}
