import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dayResult, DayWatch } from '../../src/daily/day-check.ts';
import { openDatabase } from '../../src/store/database.ts';
import type { DayCheck } from '../../src/store/days.ts';
import { Store } from '../../src/store/store.ts';

const at = (text: string) => new Date(`${text}:00Z`);
const DAY = '2026-12-26';

let dir: string;
let db: Database.Database;
let store: Store;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'day-'));
  db = openDatabase(path.join(dir, 'agent.sqlite'));
  store = new Store(db);
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true });
});

function sync(start: string, status: 'completed' | 'failed' | 'running' = 'completed') {
  const id = store.tenders.startSync(at(start));
  if (status !== 'running') store.tenders.finishSync(id, { status, error: null, metrics: null }, at(start));
}
function run(id: string, start: string, status: 'completed' | 'failed' | 'running', profileId = 'p') {
  store.runs.startRun(id, profileId, at(start));
  if (status !== 'running') db.prepare('UPDATE runs SET status = ? WHERE id = ?').run(status, id);
}

describe('dayResult', () => {
  const resultAt = (time: string) => dayResult(store, DAY, at(time), ['p'])?.result ?? null;
  const now = (time: string) => resultAt(`${DAY}T${time}`);

  it('waits while the sync can still start, and then says the day was missed', () => {
    expect(now('03:00')).toBeNull();
    expect(now('08:40')).toBeNull();
    expect(now('08:45')).toBe('missed');
    expect(resultAt('2026-12-27T01:00')).toBe('missed');
  });

  it('is fine after a sync and a completed run, also when an earlier run failed', () => {
    sync(`${DAY}T04:15`);
    run('a', `${DAY}T04:20`, 'failed');
    run('b', `${DAY}T05:20`, 'completed');
    expect(now('06:00')).toBe('ok');
  });

  it('does not count a run from before the sync', () => {
    run('a', `${DAY}T01:00`, 'completed');
    expect(now('09:00')).toBe('missed');
  });

  it('notices a failed sync and a failed run', () => {
    sync(`${DAY}T04:15`, 'failed');
    expect(now('04:20')).toBe('sync_failed');
    sync(`${DAY}T05:00`);
    run('a', `${DAY}T05:10`, 'failed');
    expect(now('05:20')).toBe('run_failed');
  });

  it('waits for a run that did not start until the day is over', () => {
    sync(`${DAY}T04:30`);
    expect(now('23:59')).toBeNull();
    expect(resultAt('2026-12-27T00:01')).toBe('not_started');
  });

  it('tells a run that works from one whose process is gone', () => {
    sync(`${DAY}T04:15`);
    run('a', `${DAY}T04:20`, 'running');
    const release = store.runs.lockRuns();
    expect(now('04:30')).toBeNull();
    release();
    expect(now('04:30')).toBe('stopped');
  });

  it('gives a sync that crashed the time to start again', () => {
    sync(`${DAY}T04:15`, 'running');
    expect(now('05:00')).toBeNull();
    expect(now('09:00')).toBe('stopped');
    const release = store.tenders.lockSync();
    expect(now('09:00')).toBeNull();
    release();
  });

  it('waits for a run that the schedule will try again, until the day is over', () => {
    sync(`${DAY}T04:15`);
    run('a', `${DAY}T04:20`, 'failed');
    store.days.isDayDone = () => false;
    expect(now('04:30')).toBeNull();
    expect(resultAt('2026-12-27T00:01')).toBe('run_failed');
  });

  it('waits for every profile, and names those whose run did not work', () => {
    const both = (time: string) => dayResult(store, DAY, at(time), ['p', 'q']);
    sync(`${DAY}T04:15`);
    run('a', `${DAY}T04:20`, 'completed');
    expect(both(`${DAY}T04:30`)).toBeNull();
    // Nobody asked for this one.
    run('x', `${DAY}T04:35`, 'failed', 'other');
    run('b', `${DAY}T04:40`, 'failed', 'q');
    expect(both(`${DAY}T06:00`)).toEqual({ day: DAY, result: 'run_failed', failed: ['q'] });
    run('c', `${DAY}T07:00`, 'completed', 'q');
    expect(both(`${DAY}T08:00`)).toEqual({ day: DAY, result: 'ok' });
  });
});

describe('DayWatch', () => {
  const alerts: DayCheck[][] = [];
  const watch = () => new DayWatch(store, ['p'], (problems) => Promise.resolve(void alerts.push(problems)));
  const check = (time: string) => watch().check(at(time));
  beforeEach(() => void (alerts.length = 0));

  it('sends one alert for a day', async () => {
    await check(`${DAY}T03:00`);
    await check(`${DAY}T08:46`);
    await check(`${DAY}T08:47`);
    expect(alerts).toEqual([[{ day: DAY, result: 'missed' }]]);
  });

  it('does not call the day of a late set-up missed', async () => {
    await check(`${DAY}T08:20`);
    await check(`${DAY}T09:00`);
    expect(alerts).toEqual([]);
    await check('2026-12-27T09:00');
    expect(alerts).toEqual([[{ day: '2026-12-27', result: 'missed' }]]);
  });

  it('reports the days when the server was off in one alert, once it is back', async () => {
    await check(`${DAY}T03:00`);
    await check('2026-12-28T06:00');
    expect(alerts).toEqual([[{ day: DAY, result: 'missed' }, { day: '2026-12-27', result: 'missed' }]]);
  });

  it('tries again when the alert could not be sent', async () => {
    await check(`${DAY}T03:00`);
    await expect(new DayWatch(store, ['p'], () => Promise.reject(new Error('offline'))).check(at(`${DAY}T09:00`))).rejects.toThrow('offline');
    await check(`${DAY}T09:01`);
    expect(alerts).toHaveLength(1);
  });

  it('alerts about the run too, when a person fixed the failed sync of that day', async () => {
    await check(`${DAY}T03:00`);
    sync(`${DAY}T04:15`, 'failed');
    await check(`${DAY}T04:20`);
    sync(`${DAY}T05:00`);
    await check(`${DAY}T05:01`);
    run('a', `${DAY}T05:05`, 'failed');
    await check(`${DAY}T05:10`);
    await check(`${DAY}T05:11`);
    expect(alerts.flat().map((a) => a.result)).toEqual(['sync_failed', 'run_failed']);
  });

  it('does not repeat an alert when the day cannot be saved', async () => {
    await check(`${DAY}T03:00`);
    const save = store.days.saveDayChecks.bind(store.days);
    store.days.saveDayChecks = () => { throw new Error('disk full'); };
    const same = watch();
    await expect(same.check(at(`${DAY}T09:00`))).rejects.toThrow('disk full');
    await expect(same.check(at(`${DAY}T09:01`))).rejects.toThrow('disk full');
    store.days.saveDayChecks = save;
    await same.check(at(`${DAY}T09:02`));
    expect(alerts).toHaveLength(1);
    expect(store.days.checkedDays().map((c) => c.day)).toContain(DAY);
  });

  it('says nothing about good days', async () => {
    await check(`${DAY}T03:00`);
    sync(`${DAY}T04:15`);
    run('a', `${DAY}T04:20`, 'completed');
    await check(`${DAY}T04:30`);
    expect(alerts).toEqual([]);
    expect(store.days.checkedDays().map((c) => c.day)).toContain(DAY);
  });

  it('alerts about a business that was added after the day was good', async () => {
    await check(`${DAY}T03:00`);
    sync(`${DAY}T04:15`);
    run('a', `${DAY}T04:20`, 'completed');
    await check(`${DAY}T05:00`);
    run('b', `${DAY}T12:00`, 'failed', 'q');
    const both = new DayWatch(store, ['p', 'q'], (problems) => Promise.resolve(void alerts.push(problems)));
    await both.check(at(`${DAY}T12:10`));
    await both.check(at(`${DAY}T12:11`));
    expect(alerts).toEqual([[{ day: DAY, result: 'run_failed', failed: ['q'] }]]);
  });

  it('alerts about each business once, whenever its result is known', async () => {
    const both = (time: string) => new DayWatch(store, ['p', 'q'], (problems) => Promise.resolve(void alerts.push(problems))).check(at(time));
    await check(`${DAY}T03:00`);
    sync(`${DAY}T04:15`);
    run('a', `${DAY}T04:20`, 'failed');
    await check(`${DAY}T05:00`);
    // Added now, and its run cannot start all day.
    await both(`${DAY}T12:00`);
    expect(alerts).toEqual([[{ day: DAY, result: 'run_failed', failed: ['p'] }]]);
    await both('2026-12-27T00:01');
    await both('2026-12-27T00:02');
    expect(alerts.slice(1)).toEqual([[{ day: DAY, result: 'not_started', failed: ['q'] }]]);
  });

  it('expects nothing of a business on the days before it was added', async () => {
    await check(`${DAY}T03:00`);
    sync(`${DAY}T04:15`);
    run('a', `${DAY}T04:20`, 'failed');
    store.days.isDayDone = () => false;
    await check(`${DAY}T05:00`);
    await new DayWatch(store, ['p', 'q'], (problems) => Promise.resolve(void alerts.push(problems))).check(at('2026-12-27T01:00'));
    expect(alerts).toEqual([[{ day: DAY, result: 'run_failed', failed: ['p'] }]]);
  });
});
