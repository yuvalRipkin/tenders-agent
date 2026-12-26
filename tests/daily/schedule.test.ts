import { describe, expect, it } from 'vitest';
import { createLogger } from '../../src/log.ts';
import { doRuns, nextRunAt, parseRunTime, runDaily } from '../../src/daily/schedule.ts';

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

describe('doRuns', () => {
  const due = ['a', 'b', 'c'].map((profileId) => ({ profileId, resume: null }));

  it('does them one after another, also after one that failed', async () => {
    const done: string[] = [];
    const run = async ({ profileId }: { profileId: string }) => {
      done.push(`${profileId} starts`);
      await Promise.resolve();
      done.push(`${profileId} ends`);
      return profileId === 'b' ? 'exit code 1' : null;
    };
    expect(await doRuns(due, run)).toBe('b: exit code 1');
    expect(done).toEqual(['a starts', 'a ends', 'b starts', 'b ends', 'c starts', 'c ends']);
    expect(await doRuns(due.slice(0, 1), run)).toBeNull();
  });

  it('starts no other one after a handover', async () => {
    const handingOver = new AbortController();
    const done: string[] = [];
    await doRuns(due, ({ profileId }) => { done.push(profileId); handingOver.abort(); return Promise.resolve(null); }, handingOver.signal);
    expect(done).toEqual(['a']);
  });
});

describe('runDaily', () => {
  class Stopped extends Error {}

  /** Plays the schedule on a fake clock. `outcome` says what each run does, by its number. */
  async function play(options: {
    from: string;
    until: string;
    outcome?: (run: number) => { saved: boolean; failure: string | null };
    /** What each sync does, by its number. */
    syncOutcome?: (sync: number) => 'read' | 'crashed' | 'refused';
    online?: (now: Date) => boolean;
    ranBefore?: string[];
    /** The number of the run that failed and may be tried once more. */
    retryAfter?: number;
    /** The work during which a new container takes over. */
    handOverIn?: 'sync' | 'run' | 'sleep';
  }) {
    let clock = at(options.from).getTime();
    const saved = new Set(options.ranBefore);
    const day = (date: Date) => date.toISOString().slice(0, 10);
    const starts: string[] = [];
    const synced = new Set<string>();
    let syncs = 0;
    const handingOver = new AbortController();
    const doing = (what: 'sync' | 'run' | 'sleep') => { if (options.handOverIn === what) handingOver.abort(); };
    const advance = (ms: number) => {
      clock += ms;
      if (clock >= at(options.until).getTime()) throw new Stopped();
      return Promise.resolve();
    };
    const now = () => new Date(clock);
    const readDatabase = () => {
      if (handingOver.signal.aborted) throw new Error('a newer version may have changed the database');
      return true;
    };
    await runDaily({
      runMinute: parseRunTime('04:15'),
      now,
      sleep: (ms) => { doing('sleep'); return advance(ms); },
      isDone: (date) => readDatabase() && saved.has(day(date)),
      isSynced: (date) => readDatabase() && synced.has(day(date)),
      sync: () => {
        syncs += 1;
        doing('sync');
        const outcome = options.syncOutcome?.(syncs) ?? 'read';
        if (outcome === 'read') synced.add(day(now()));
        if (outcome === 'refused') saved.add(day(now()));
        return Promise.resolve(outcome === 'read' ? null : 'exit code 1');
      },
      willRetry: () => starts.length === options.retryAfter,
      isOnline: () => Promise.resolve(options.online?.(now()) ?? true),
      run: async () => {
        starts.push(now().toISOString().slice(0, 16));
        const { saved: isSaved, failure } = options.outcome?.(starts.length) ?? { saved: true, failure: null };
        if (isSaved) saved.add(day(now()));
        doing('run');
        await advance(60_000);
        return failure;
      },
      log: createLogger({ write: () => undefined }),
      handOver: handingOver.signal,
    }).catch((error: unknown) => {
      if (!(error instanceof Stopped)) throw error;
    });
    return Object.assign(starts, { syncs });
  }

  it.each([
    ['sync', 1, 0],
    ['run', 1, 1],
    ['sleep', 0, 0],
  ] as const)('ends after the %s that is working when a new container takes over', async (handOverIn, syncs, runs) => {
    for (const failure of [null, 'exit code 1']) {
      const starts = await play({
        from: '2026-12-26T01:00', until: '2026-12-28T12:00', handOverIn, outcome: () => ({ saved: false, failure }),
      });
      expect([starts.syncs, starts.length]).toEqual([syncs, runs]);
    }
  });

  it('runs once a day', async () => {
    const starts = await play({ from: '2026-12-26T01:00', until: '2026-12-28T12:00' });
    expect([...starts]).toEqual(['2026-12-26T04:15', '2026-12-27T04:15', '2026-12-28T04:15']);
  });

  it('never repeats a failed run on the same day, because it may have been billed', async () => {
    const starts = await play({
      from: '2026-12-26T01:00', until: '2026-12-27T12:00', outcome: () => ({ saved: true, failure: 'exit code 1' }),
    });
    expect([...starts]).toEqual(['2026-12-26T04:15', '2026-12-27T04:15']);
  });

  it('tries a failed run once more after 30 minutes, without another sync', async () => {
    const starts = await play({
      from: '2026-12-26T08:10', until: '2026-12-27T04:00', retryAfter: 1,
      outcome: (run) => ({ saved: run === 2, failure: 'exit code 1' }),
    });
    expect([...starts]).toEqual(['2026-12-26T08:10', '2026-12-26T08:41']);
    expect(starts.syncs).toBe(1);
  });

  it('does not run again when it restarts after a run', async () => {
    const starts = await play({ from: '2026-12-26T05:00', until: '2026-12-27T04:00', ranBefore: ['2026-12-26'] });
    expect([...starts]).toEqual([]);
  });

  it('tries again after 10 minutes when a run could not begin, and then stops', async () => {
    const starts = await play({
      from: '2026-12-26T04:00', until: '2026-12-27T04:00',
      outcome: (run) => (run < 3 ? { saved: false, failure: 'exit code 1' } : { saved: true, failure: null }),
    });
    expect([...starts]).toEqual(['2026-12-26T04:15', '2026-12-26T04:26', '2026-12-26T04:37']);
  });

  it('stops trying to sync when the site is about to close', async () => {
    const starts = await play({ from: '2026-12-26T08:00', until: '2026-12-27T04:00', syncOutcome: () => 'crashed' });
    expect(starts.syncs).toBe(2);
    expect([...starts]).toEqual([]);
  });

  it('reads the site once a day, also when the run is tried again', async () => {
    const starts = await play({
      from: '2026-12-26T04:00', until: '2026-12-27T04:00',
      outcome: (run) => (run < 3 ? { saved: false, failure: 'exit code 1' } : { saved: true, failure: null }),
    });
    expect(starts.syncs).toBe(1);
  });

  it('continues a sync that crashed, and only then pays for a run', async () => {
    const starts = await play({
      from: '2026-12-26T04:00', until: '2026-12-27T04:00', syncOutcome: (sync) => (sync < 3 ? 'crashed' : 'read'),
    });
    expect([...starts]).toEqual(['2026-12-26T04:35']);
  });

  it('starts the run after the site closed, when the sync ended late', async () => {
    const starts = await play({
      from: '2026-12-26T08:14', until: '2026-12-27T04:00',
      outcome: (run) => (run < 3 ? { saved: false, failure: 'exit code 1' } : { saved: true, failure: null }),
    });
    expect([...starts]).toEqual(['2026-12-26T08:14', '2026-12-26T08:25', '2026-12-26T08:36']);
    expect(starts.syncs).toBe(1);
  });

  it('neither asks again nor pays on a day when the site refused', async () => {
    const starts = await play({ from: '2026-12-26T04:00', until: '2026-12-27T04:00', syncOutcome: () => 'refused' });
    expect(starts.syncs).toBe(1);
    expect([...starts]).toEqual([]);
  });

  it('waits for the network before it starts a run', async () => {
    const starts = await play({
      from: '2026-12-26T06:30', until: '2026-12-27T04:00', online: (now) => now >= at('2026-12-26T06:33'),
    });
    expect([...starts]).toEqual(['2026-12-26T06:33']);
  });
});
