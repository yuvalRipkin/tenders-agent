import { describe, expect, it } from 'vitest';
import { createLogger } from '../src/log.ts';
import { nextRunAt, parseRunTime, runDaily } from '../src/schedule.ts';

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
    ['waits for the planned time', '2026-12-26T01:00', false, '2026-12-26T04:15'],
    ['starts at the planned time', '2026-12-26T04:15', false, '2026-12-26T04:15'],
    ['starts late when the host was off', '2026-12-26T06:30', false, '2026-12-26T06:30'],
    ['skips the day when the site closes soon', '2026-12-26T08:20', false, '2026-12-27T04:15'],
    ['skips the day when the site is closed', '2026-12-26T15:00', false, '2026-12-27T04:15'],
    ['does not run twice in a day', '2026-12-26T04:40', true, '2026-12-27T04:15'],
    ['counts an earlier manual run', '2026-12-26T04:10', true, '2026-12-27T04:15'],
    ['crosses the end of the year', '2026-12-31T09:00', true, '2027-01-01T04:15'],
    ['keeps the UTC hour in summer time', '2027-07-01T03:00', false, '2027-07-01T04:15'],
  ])('%s', (_, now, ranToday, expected) => {
    expect(nextRunAt(at(now), minute, ranToday)).toEqual(at(expected));
  });
});

describe('runDaily', () => {
  class Stopped extends Error {}

  /** Plays the schedule on a fake clock. `outcome` says what each run does, by its number. */
  async function play(options: {
    from: string;
    until: string;
    outcome?: (run: number) => { saved: boolean; failure: string | null };
    online?: (now: Date) => boolean;
    ranBefore?: string[];
  }) {
    let clock = at(options.from).getTime();
    const saved = new Set(options.ranBefore);
    const day = (date: Date) => date.toISOString().slice(0, 10);
    const starts: string[] = [];
    const advance = (ms: number) => {
      clock += ms;
      if (clock >= at(options.until).getTime()) throw new Stopped();
      return Promise.resolve();
    };
    const now = () => new Date(clock);
    await runDaily({
      runMinute: parseRunTime('04:15'),
      now,
      sleep: advance,
      ranOn: (date) => saved.has(day(date)),
      isOnline: () => Promise.resolve(options.online?.(now()) ?? true),
      run: async () => {
        starts.push(now().toISOString().slice(0, 16));
        const { saved: isSaved, failure } = options.outcome?.(starts.length) ?? { saved: true, failure: null };
        if (isSaved) saved.add(day(now()));
        await advance(60_000);
        return failure;
      },
      log: createLogger({ write: () => undefined }),
    }).catch((error: unknown) => {
      if (!(error instanceof Stopped)) throw error;
    });
    return starts;
  }

  it('runs once a day', async () => {
    const starts = await play({ from: '2026-12-26T01:00', until: '2026-12-28T12:00' });
    expect(starts).toEqual(['2026-12-26T04:15', '2026-12-27T04:15', '2026-12-28T04:15']);
  });

  it('never repeats a failed run on the same day, because it may have been billed', async () => {
    const starts = await play({
      from: '2026-12-26T01:00', until: '2026-12-27T12:00', outcome: () => ({ saved: true, failure: 'exit code 1' }),
    });
    expect(starts).toEqual(['2026-12-26T04:15', '2026-12-27T04:15']);
  });

  it('does not run again when it restarts after a run', async () => {
    const starts = await play({ from: '2026-12-26T05:00', until: '2026-12-27T04:00', ranBefore: ['2026-12-26'] });
    expect(starts).toEqual([]);
  });

  it('tries again after 10 minutes when a run could not begin, and then stops', async () => {
    const starts = await play({
      from: '2026-12-26T04:00', until: '2026-12-27T04:00',
      outcome: (run) => (run < 3 ? { saved: false, failure: 'exit code 1' } : { saved: true, failure: null }),
    });
    expect(starts).toEqual(['2026-12-26T04:15', '2026-12-26T04:26', '2026-12-26T04:37']);
  });

  it('stops trying when the site is about to close', async () => {
    const starts = await play({
      from: '2026-12-26T08:00', until: '2026-12-27T04:00', outcome: () => ({ saved: false, failure: 'exit code 1' }),
    });
    expect(starts).toEqual(['2026-12-26T08:00', '2026-12-26T08:11']);
  });

  it('waits for the network before it starts a run', async () => {
    const starts = await play({
      from: '2026-12-26T06:30', until: '2026-12-27T04:00', online: (now) => now >= at('2026-12-26T06:33'),
    });
    expect(starts).toEqual(['2026-12-26T06:33']);
  });
});
