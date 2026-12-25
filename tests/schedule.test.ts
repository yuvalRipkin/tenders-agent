import { describe, expect, it } from 'vitest';
import { nextRunAt, parseRunTime } from '../src/schedule.ts';

const at = (text: string) => new Date(`${text}:00Z`);

describe('parseRunTime', () => {
  it.each([['04:00', 240], ['04:15', 255], ['08:14', 494]])('accepts %s', (text, minute) => {
    expect(parseRunTime(text)).toBe(minute);
  });

  it.each(['03:59', '08:15', '08:45', '4:15', '24:00', '04:60', '', 'daily'])('refuses "%s"', (text) => {
    expect(() => parseRunTime(text)).toThrow(/RUN_AT_UTC/);
  });
});

describe('nextRunAt', () => {
  const minute = parseRunTime('04:15');
  it.each([
    ['waits for the planned time', '2026-12-26T01:00', null, '2026-12-26T04:15'],
    ['starts at the planned time', '2026-12-26T04:15', '2026-12-25T04:15', '2026-12-26T04:15'],
    ['starts late when the host was off', '2026-12-26T06:30', '2026-12-25T04:15', '2026-12-26T06:30'],
    ['skips the day when the site closes soon', '2026-12-26T08:20', null, '2026-12-27T04:15'],
    ['skips the day when the site is closed', '2026-12-26T15:00', null, '2026-12-27T04:15'],
    ['does not run twice in a day', '2026-12-26T04:40', '2026-12-26T04:15', '2026-12-27T04:15'],
    ['counts an earlier manual run', '2026-12-26T04:10', '2026-12-26T04:05', '2026-12-27T04:15'],
    ['crosses the end of the year', '2026-12-31T09:00', '2026-12-31T04:15', '2027-01-01T04:15'],
    ['keeps the UTC hour in summer time', '2027-07-01T03:00', '2027-06-30T04:15', '2027-07-01T04:15'],
  ])('%s', (_, now, last, expected) => {
    expect(nextRunAt(at(now), minute, last ? at(last) : null)).toEqual(at(expected));
  });
});
