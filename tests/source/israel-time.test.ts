import { describe, expect, it } from 'vitest';
import { israelDaysBetween, israelHour, parseIsraelDate, parseIsraelDateTime } from '../../src/source/israel-time.ts';

describe('parseIsraelDateTime', () => {
  it.each([
    ['winter', '31/01/2027 12:00', '2027-01-31T10:00:00.000Z'],
    ['summer', '15/07/2026 12:00', '2026-07-15T09:00:00.000Z'],
    ['the format of the detail page', '14/01/2027 ,12:00', '2027-01-14T10:00:00.000Z'],
    ['the morning after clocks move forward', '27/03/2026 08:00', '2026-03-27T05:00:00.000Z'],
    ['just after midnight', '01/01/2027 00:30', '2026-12-31T22:30:00.000Z'],
  ])('reads %s', (_, text, expected) => {
    expect(parseIsraelDateTime(text)).toBe(expected);
  });

  it.each(['31/02/2027 12:00', '14/01/2027 25:00', '14/01/2027', '2027-01-14 12:00', ''])(
    'rejects %j',
    (text) => {
      expect(parseIsraelDateTime(text)).toBeNull();
    },
  );
});

describe('parseIsraelDate', () => {
  it('reads a date and rejects an impossible one', () => {
    expect(parseIsraelDate('24/12/2026')).toBe('2026-12-24');
    expect(parseIsraelDate('31/11/2026')).toBeNull();
  });
});

describe('the clock and calendar in Israel', () => {
  // Summer time starts on 2027-03-26 at 02:00, and ends on 2027-10-31 at 02:00.
  it.each([
    ['2027-03-25T06:00:00Z', 8],
    ['2027-03-26T05:00:00Z', 8],
    ['2027-10-30T05:00:00Z', 8],
    ['2027-10-31T06:00:00Z', 8],
    ['2026-12-25T22:30:00Z', 0],
  ])('reads the hour at %s', (at, hour) => {
    expect(israelHour(new Date(at))).toBe(hour);
  });

  it.each([
    ['one minute over midnight', '2026-12-26T21:59:00Z', '2026-12-26T22:00:00Z', 1],
    ['a whole day without a midnight more', '2026-12-25T22:00:00Z', '2026-12-26T21:59:00Z', 0],
    ['over the day of 23 hours', '2027-03-25T06:00:00Z', '2027-03-27T05:00:00Z', 2],
    ['over the day of 25 hours', '2027-10-30T05:00:00Z', '2027-11-01T06:00:00Z', 2],
  ])('counts days: %s', (_, from, to, days) => {
    expect(israelDaysBetween(new Date(from), new Date(to))).toBe(days);
  });
});
