import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Decision, RunMetrics } from '../../src/graph/state.ts';
import type { Profile } from '../../src/profile.ts';
import { openDatabase } from '../../src/store/database.ts';
import { TenderStore, type RunResult } from '../../src/store/store.ts';
import { NOW, tender } from '../helpers/tenders.ts';

const profile: Profile = { id: 'p1', goal: 'מטרה', description: 'תיאור', exclusions: [] };
const metrics: RunMetrics = {
  fetched: 1, removed: { not_open: 2 }, evaluated: 1, investigated: 0, matched: 1, steps: 5, costUsd: 0.01,
};
const decision = (publicationNumber: string, overrides: Partial<Decision> = {}): Decision => ({
  publicationNumber, verdict: 'match', score: 80, confidence: 0.9, reason: 'מתאים', decidedBy: 'evaluate', ...overrides,
});
const result = (overrides: Partial<RunResult> = {}): RunResult => ({
  runId: 'r1', profile, at: NOW, tenders: [tender('1')], decisions: [decision('1')], metrics, report: 'דוח', sourceFailure: null, pagesRead: [], pagesFailed: [], ...overrides,
});

let dir: string;
let file: string;
let db: Database.Database;
let store: TenderStore;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'store-'));
  file = path.join(dir, 'new-folder', 'agent.sqlite');
  db = openDatabase(file);
  store = new TenderStore(db);
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true });
});

describe('hasRunOn', () => {
  it('counts any run of that UTC day, also a failed one, and no run of another day', () => {
    expect(store.hasRunOn(NOW)).toBe(false);
    const nextMonth = new Date(NOW.getTime() + 30 * 24 * 60 * 60_000);
    store.startRun('future', 'p2', nextMonth);
    expect(store.hasRunOn(NOW)).toBe(false);
    store.startRun('r1', 'p1', NOW);
    store.failRun('r1', 'stopped', null, NOW);
    expect(store.hasRunOn(NOW)).toBe(true);
  });
});

describe('recentRuns', () => {
  it('lists the newest first', () => {
    store.startRun('r1', 'p1', NOW);
    store.startRun('r2', 'p1', new Date(NOW.getTime() + 1));
    store.startRun('r3', 'p1', new Date(NOW.getTime() + 2));
    expect(store.recentRuns(2).map((run) => run.id)).toEqual(['r3', 'r2']);
  });
});

describe('openDatabase', () => {
  it('keeps the data when the file is opened again', () => {
    store.startRun('r1', 'p1', NOW);
    store.completeRun(result());
    db.close();
    db = openDatabase(file);
    expect(new TenderStore(db).decidedNumbers(profile)).toEqual(new Set(['1']));
  });

  it('refuses a database from a newer version', () => {
    db.pragma('user_version = 999');
    expect(() => openDatabase(file)).toThrow(/newer version/);
  });
});

describe('TenderStore', () => {
  beforeEach(() => store.startRun('r1', 'p1', NOW));

  it('remembers decisions separately for each profile', () => {
    store.completeRun(result());
    expect(store.decidedNumbers(profile)).toEqual(new Set(['1']));
    expect(store.decidedNumbers({ ...profile, id: 'p2' })).toEqual(new Set());
  });

  it('saves the same result twice without duplicates', () => {
    store.completeRun(result());
    store.completeRun(result());
    expect(db.prepare('SELECT count(*) FROM matches').pluck().get()).toBe(1);
    expect(store.getRun('r1')).toMatchObject({ status: 'completed', metrics, report: 'דוח' });
  });

  it('judges rejections again when the text of the profile changes, but never what was reported', () => {
    store.completeRun(
      result({ tenders: [tender('1'), tender('2')], decisions: [decision('1'), decision('2', { verdict: 'reject' })] }),
    );
    expect(store.decidedNumbers({ ...profile, exclusions: ['ציוד'] })).toEqual(new Set(['1', '2']));
    const changed = { ...profile, goal: 'מטרה אחרת' };
    expect(store.decidedNumbers(changed)).toEqual(new Set(['1']));

    store.startRun('r2', 'p1', NOW);
    store.completeRun(result({ runId: 'r2', profile: changed, tenders: [tender('2')], decisions: [decision('2')] }));
    expect(store.decidedNumbers(profile)).toEqual(new Set(['1', '2']));
  });

  it('keeps a newer rejection when an older run is resumed, whatever text each used', () => {
    const later = new Date('2026-12-27T05:00:00Z');
    const changed = { ...profile, goal: 'מטרה אחרת' };
    const reject = [decision('1', { verdict: 'reject' })];
    for (const [runId, newer] of [['r2', profile], ['r3', changed]] as const) {
      store.startRun(runId, 'p1', later);
      store.completeRun(result({ runId, profile: newer, at: later, decisions: reject }));
      expect(store.decidedNumbers(profile, 'r1')).toEqual(new Set(['1']));
      store.completeRun(result({ at: later, decisions: reject }));
      expect(db.prepare('SELECT run_id FROM matches').pluck().get()).toBe(runId);
    }
  });

  it('lists pages that failed, oldest failure first, until they are read', () => {
    const tenders = [tender('1'), tender('2'), tender('3')];
    const save = (day: string, pages: Partial<RunResult>) =>
      store.completeRun(result({ tenders, at: new Date(`2026-12-${day}T05:00:00Z`), ...pages }));
    save('26', { pagesFailed: ['1'] });
    save('27', { pagesFailed: ['2'] });
    expect(store.unreadableNumbers()).toEqual(['1', '2']);
    save('28', { pagesFailed: ['1'], pagesRead: ['3'] });
    expect(store.unreadableNumbers()).toEqual(['2', '1']);
    save('29', { pagesRead: ['2'] });
    expect(store.unreadableNumbers()).toEqual(['1']);
  });

  it('updates a tender but keeps when it was first seen and what the decision was based on', () => {
    store.completeRun(result());
    const later = new Date('2026-12-27T05:00:00Z');
    store.startRun('r2', 'p1', later);
    const extended = tender('1', { deadline: '2027-02-28T10:00:00.000Z' });
    store.completeRun(result({ runId: 'r2', at: later, tenders: [extended], decisions: [] }));
    expect(db.prepare('SELECT deadline, first_seen_at, last_seen_at FROM tenders').get()).toEqual({
      deadline: extended.deadline,
      first_seen_at: NOW.toISOString(),
      last_seen_at: later.toISOString(),
    });
    expect(db.prepare('SELECT deadline FROM matches').pluck().get()).toBe(tender('1').deadline);
  });

  it('does not replace a tender with an older record', () => {
    store.completeRun(result({ tenders: [tender('1', { updatedOn: '2026-12-25', title: 'חדש' })] }));
    store.completeRun(result({ tenders: [tender('1', { updatedOn: '2026-12-24', title: 'ישן' })] }));
    expect(db.prepare('SELECT title FROM tenders').pluck().get()).toBe('חדש');
  });

  it('saves nothing when one decision cannot be saved', () => {
    expect(() => store.completeRun(result({ decisions: [decision('1'), decision('2')] }))).toThrow(/unknown tender 2/);
    expect(store.decidedNumbers(profile).size).toBe(0);
    expect(db.prepare('SELECT count(*) FROM tenders').pluck().get()).toBe(0);
    expect(store.getRun('r1')?.status).toBe('running');
  });

  it('reopens a failed run and refuses a completed or unknown one', () => {
    store.reopenRun('r1');
    store.failRun('r1', 'Error: x', null, NOW);
    expect(store.getRun('r1')).toMatchObject({ status: 'failed', error: 'Error: x' });
    store.reopenRun('r1');
    expect(store.getRun('r1')).toMatchObject({ status: 'running', error: null, finishedAt: null });
    store.completeRun(result());
    expect(() => store.reopenRun('r1')).toThrow(/No unfinished run/);
    expect(() => store.reopenRun('nope')).toThrow(/No unfinished run/);
  });

  it('stores feedback about a known tender only', () => {
    store.completeRun(result());
    store.addFeedback({ publicationNumber: '1', profileId: 'p1', relevant: false, note: 'קטן מדי' }, NOW);
    expect(store.listFeedback('p1')).toEqual([
      { publicationNumber: '1', profileId: 'p1', relevant: false, note: 'קטן מדי', createdAt: NOW.toISOString() },
    ]);
    expect(() =>
      store.addFeedback({ publicationNumber: '9', profileId: 'p1', relevant: true, note: null }, NOW),
    ).toThrow(/FOREIGN KEY/);
  });
});
