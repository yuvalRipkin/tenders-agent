import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Profile } from '../../src/profile.ts';
import { openDatabase } from '../../src/store/database.ts';
import type { RunMetrics, RunResult } from '../../src/store/runs.ts';
import { Store } from '../../src/store/store.ts';
import type { Decision } from '../../src/tender/judgment.ts';
import { fingerprint, shownToEvaluate } from '../../src/tender/shown.ts';
import type { Tender } from '../../src/tender/tender.ts';
import { details, NOW, tender } from '../helpers/tenders.ts';

const profile: Profile = { id: 'p1', goal: 'מטרה', description: 'תיאור', exclusions: [] };
const metrics: RunMetrics = {
  fetched: 1, removed: { not_open: 2 }, evaluated: 1, investigated: 0, matched: 1, steps: 5, costUsd: 0.01,
};
const seen = (t: Tender) => fingerprint(shownToEvaluate(t));
const decision = (publicationNumber: string, overrides: Partial<Decision> = {}): Decision => ({
  publicationNumber, verdict: 'match', score: 80, confidence: 0.9, reason: 'מתאים', decidedBy: 'evaluate', seen: seen(tender(publicationNumber)), ...overrides,
});
const result = (overrides: Partial<RunResult> = {}): RunResult => ({
  runId: 'r1', profile, at: NOW, tenders: [tender('1')], decisions: [decision('1')], evaluated: ['1'], investigated: [], metrics, updates: [], report: 'דוח', ...overrides,
});

let dir: string;
let file: string;
let db: Database.Database;
let store: Store;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'store-'));
  file = path.join(dir, 'new-folder', 'agent.sqlite');
  db = openDatabase(file);
  store = new Store(db);
  store.tenders.saveList([tender('1'), tender('2')], true, NOW);
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true });
});

describe('isDayDone', () => {
  const at = (time: string) => new Date(`2026-12-26T${time}:00Z`);
  const sync = (from: string, to: string, status: 'completed' | 'failed') =>
    store.tenders.finishSync(store.tenders.startSync(at(from)), { status, error: null, metrics: null }, at(to));

  it('needs a run after the first sync of the day, whether it succeeded or not', () => {
    // A person can run the agent at any hour. That must not cancel the sync.
    store.runs.startRun('night', 'p1', at('01:00'));
    expect(store.days.isDayDone(NOW, ['p1'])).toBe(false);
    sync('04:15', '04:20', 'completed');
    store.runs.startRun('tomorrow', 'p1', new Date('2026-12-27T05:00:00Z'));
    expect(store.days.isDayDone(NOW, ['p1'])).toBe(false);
    store.runs.startRun('r1', 'p1', at('04:21'));
    store.runs.failRun('r1', 'stopped', null, at('04:22'));
    expect(store.days.isDayDone(NOW, ['p1'])).toBe(true);
    // A second sync by hand must not start a second paid run.
    sync('07:00', '07:10', 'completed');
    expect(store.days.isDayDone(NOW, ['p1'])).toBe(true);
  });

  it('leaves the day open for one retry of a run that the schedule started', () => {
    sync('04:15', '04:20', 'completed');
    store.runs.startRun('r1', 'p1', at('04:21'), { automatic: true });
    // A crash leaves the run as running.
    expect(store.days.runToRetry(NOW, 'p1')).toBe('r1');
    store.runs.failRun('r1', 'stopped', null, at('04:22'));
    expect([store.days.runToRetry(NOW, 'p1'), store.days.isDayDone(NOW, ['p1'])]).toEqual(['r1', false]);
    expect(store.days.runToRetry(new Date('2026-12-27T05:00:00Z'), 'p1')).toBeNull();
    store.runs.reopenRun('r1');
    store.runs.failRun('r1', 'stopped', null, at('05:00'));
    expect([store.days.runToRetry(NOW, 'p1'), store.days.isDayDone(NOW, ['p1'])]).toEqual([null, true]);
  });

  it('needs a run for each profile, and retries only the one that failed', () => {
    const due = () => store.days.dueRuns(NOW, ['p1', 'p2']);
    sync('04:15', '04:20', 'completed');
    expect(due()).toEqual([{ profileId: 'p1', resume: null }, { profileId: 'p2', resume: null }]);
    store.runs.startRun('r1', 'p1', at('04:21'), { automatic: true });
    store.runs.failRun('r1', 'stopped', null, at('04:22'));
    // A run of another profile finishes nothing here.
    store.runs.startRun('r3', 'p3', at('04:22'));
    store.runs.startRun('r2', 'p2', at('04:23'), { automatic: true });
    db.prepare(`UPDATE runs SET status = 'completed' WHERE id = 'r2'`).run();
    expect(due()).toEqual([{ profileId: 'p1', resume: 'r1' }]);
    expect(store.days.isDayDone(NOW, ['p1', 'p2'])).toBe(false);
    expect(store.days.isDayDone(NOW, ['p2'])).toBe(true);
    store.runs.reopenRun('r1');
    store.runs.failRun('r1', 'stopped', null, at('05:00'));
    expect(due()).toEqual([]);
    expect(store.days.isDayDone(NOW, ['p1', 'p2'])).toBe(true);
  });

  it('needs no retry when another run of the day succeeded', () => {
    sync('04:15', '04:20', 'completed');
    store.runs.startRun('r1', 'p1', at('04:21'), { automatic: true });
    store.runs.failRun('r1', 'stopped', null, at('04:22'));
    store.runs.startRun('r2', 'p1', at('04:30'));
    store.runs.completeRun(result({ runId: 'r2', at: at('04:31') }));
    expect([store.days.runToRetry(NOW, 'p1'), store.days.isDayDone(NOW, ['p1'])]).toEqual([null, true]);
  });

  it('is true when the site could not be read, until a person syncs', () => {
    store.tenders.startSync(at('04:10'));
    expect(store.days.isDayDone(NOW, ['p1'])).toBe(false);
    sync('04:15', '04:16', 'failed');
    expect(store.days.isDayDone(NOW, ['p1'])).toBe(true);
    expect(store.tenders.lastSync()).toBeNull();
    sync('05:00', '05:05', 'completed');
    expect(store.days.isDayDone(NOW, ['p1'])).toBe(false);
  });
});

describe('recentRuns', () => {
  it('lists the newest first', () => {
    store.runs.startRun('r1', 'p1', NOW);
    store.runs.startRun('r2', 'p1', new Date(NOW.getTime() + 1));
    store.runs.startRun('r3', 'p1', new Date(NOW.getTime() + 2));
    expect(store.runs.recentRuns(2).map((run) => run.id)).toEqual(['r3', 'r2']);
  });
});

/** The tables of reminders before several businesses had them. */
const OLD_REMINDERS = `
  DROP TABLE day_profiles;
  DROP TABLE chosen_businesses;
  DROP TABLE reminders;
  DROP TABLE reminder_batches;
  CREATE TABLE reminder_batches (id INTEGER PRIMARY KEY, created_at TEXT NOT NULL, asked_at TEXT, approved INTEGER, closed_at TEXT) STRICT;
  CREATE TABLE reminders (
    publication_number TEXT NOT NULL REFERENCES tenders, deadline TEXT NOT NULL, stage TEXT NOT NULL,
    batch_id INTEGER NOT NULL REFERENCES reminder_batches, sent INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (publication_number, deadline, stage)
  ) STRICT;
`;

describe('openDatabase', () => {
  it('keeps the data when the file is opened again', () => {
    store.runs.startRun('r1', 'p1', NOW);
    store.runs.completeRun(result());
    db.close();
    db = openDatabase(file);
    expect(new Store(db).matches.decidedNumbers(profile)).toEqual(new Set(['1']));
  });

  it('keeps a change of the profile that was saved before company facts were', () => {
    db.exec(OLD_REMINDERS);
    db.exec(`
      DROP TABLE profile_changes;
      CREATE TABLE profile_changes (
        id INTEGER PRIMARY KEY AUTOINCREMENT, turn_id INTEGER NOT NULL REFERENCES chat_turns, profile_id TEXT NOT NULL,
        before TEXT NOT NULL, after TEXT NOT NULL, file TEXT NOT NULL, accepted INTEGER, answered_at TEXT
      ) STRICT;
    `);
    const profileFile = { id: 'p1', goal: 'a', description: 'b', exclusions: [] };
    const turn = store.chat.startTurn({ channel: 'test', profileId: 'p1', messageId: null, day: '2026-12-26', message: 'x' }, NOW);
    const [before, after] = [JSON.stringify(profileFile), JSON.stringify({ ...profileFile, goal: 'c' })];
    db.prepare('INSERT INTO profile_changes VALUES (4, ?, ?, ?, ?, ?, 1, ?)').run(turn, 'p1', before, after, before, NOW.toISOString());
    db.pragma(`user_version = ${(db.pragma('user_version', { simple: true }) as number) - 2}`);
    db.close();
    db = openDatabase(file);
    const { chat } = new Store(db);
    expect(chat.currentProfile(profileFile)).toEqual({ profile: { ...profileFile, goal: 'c' }, fileChanged: false });
    expect(chat.savedChanges('p1', 5)).toMatchObject([{ number: 1, before: { profile: profileFile } }]);
    expect(chat.savedCompany('p1')).toBeNull();
    expect(chat.propose(turn!, { before: { profile: { ...profileFile, goal: 'c' } }, after: { profile: profileFile } }, profileFile)).toBe(5);
  });

  it('gives each saved reminder to the business whose report showed the tender', () => {
    store.tenders.saveList([tender('1'), tender('2')], true, NOW);
    store.runs.startRun('r1', 'p1', NOW);
    store.runs.completeRun(result());
    store.runs.saveReportAnswer('r1', true, NOW);
    // The person tried another profile by hand, and did not approve its report.
    store.runs.startRun('r2', 'p0', new Date(NOW.getTime() + 1));
    store.runs.completeRun(result({ runId: 'r2', profile: { ...profile, id: 'p0' } }));
    store.runs.startRun('r3', 'p2', new Date(NOW.getTime() + 2));
    const [deadline, at] = ['2027-01-01T10:00:00.000Z', NOW.toISOString()];
    db.exec(OLD_REMINDERS);
    // The second one has no saved match, so it goes to the last run.
    db.exec(`INSERT INTO reminder_batches VALUES (3, '${at}', '${at}', 1, '${at}'), (4, '${at}', NULL, NULL, NULL);
      INSERT INTO reminders VALUES ('1', '${deadline}', 'week', 3, 1), ('2', '${deadline}', 'week', 4, 0);`);
    db.pragma(`user_version = ${(db.pragma('user_version', { simple: true }) as number) - 1}`);
    db.close();
    db = openDatabase(file);
    const { reminders } = new Store(db);
    expect([3, 4].map((id) => reminders.getReminderBatch(id)?.profileId)).toEqual(['p1', 'p2']);
    expect(reminders.lastRemindedDeadline('p1', '1')).toBe(deadline);
    expect(reminders.isReminded('p1', { publicationNumber: '1', deadline, stage: 'week' })).toBe(true);
    expect(reminders.isReminded('p2', { publicationNumber: '1', deadline, stage: 'week' })).toBe(false);
  });

  it('keeps saved triage requests when their table is made again', () => {
    store.tenders.saveList([tender('1')], true, NOW);
    db.exec(OLD_REMINDERS);
    db.exec(`
      DROP TABLE tender_types;
      DROP TABLE sent_traces;
      DROP TABLE triage_requests;
      CREATE TABLE triage_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT, publication_number TEXT NOT NULL REFERENCES tenders,
        kind TEXT NOT NULL CHECK (kind IN ('card', 'question')), company_id TEXT, question TEXT, result TEXT, error TEXT,
        cost_usd REAL NOT NULL, started_at TEXT NOT NULL, finished_at TEXT
      ) STRICT;
      CREATE INDEX triage_requests_by_tender ON triage_requests (publication_number, kind);
      INSERT INTO triage_requests VALUES (7, '1', 'question', NULL, 'מה?', '{}', NULL, 0.01, '${NOW.toISOString()}', NULL);
    `);
    // The table was made again five steps ago, and the steps after it added sent_traces and tender_types, and made profile_changes and reminders again. A later step makes this number wrong.
    db.pragma(`user_version = ${(db.pragma('user_version', { simple: true }) as number) - 5}`);
    db.close();
    db = openDatabase(file);
    const { triage } = new Store(db);
    expect(triage.spentSince(NOW)).toBe(0.01);
    expect(triage.start({ publicationNumber: '1', kind: 'dates_and_papers', companyId: null, question: null }, 0.09, NOW)).toBe(8);
  });

  it('refuses a database from a newer version', () => {
    db.pragma('user_version = 999');
    expect(() => openDatabase(file)).toThrow(/newer version/);
  });
});

describe('Store', () => {
  beforeEach(() => store.runs.startRun('r1', 'p1', NOW));

  it('remembers decisions separately for each profile', () => {
    store.runs.completeRun(result());
    expect(store.matches.decidedNumbers(profile)).toEqual(new Set(['1']));
    expect(store.matches.decidedNumbers({ ...profile, id: 'p2' })).toEqual(new Set());
  });

  it('saves the same result twice without duplicates', () => {
    store.runs.completeRun(result());
    store.runs.completeRun(result());
    expect(db.prepare('SELECT count(*) FROM matches').pluck().get()).toBe(1);
    expect(store.runs.getRun('r1')).toMatchObject({ status: 'completed', metrics, report: 'דוח' });
  });

  it('judges rejections again when the text of the profile changes, but never what was reported', () => {
    store.runs.completeRun(
      result({ tenders: [tender('1'), tender('2')], decisions: [decision('1'), decision('2', { verdict: 'reject' })] }),
    );
    expect(store.matches.decidedNumbers({ ...profile, exclusions: ['ציוד'] })).toEqual(new Set(['1', '2']));
    const changed = { ...profile, goal: 'מטרה אחרת' };
    expect(store.matches.decidedNumbers(changed)).toEqual(new Set(['1']));

    store.runs.startRun('r2', 'p1', NOW);
    store.runs.completeRun(result({ runId: 'r2', profile: changed, tenders: [tender('2')], decisions: [decision('2')] }));
    expect(store.matches.decidedNumbers(profile)).toEqual(new Set(['1', '2']));
  });

  it('keeps a newer rejection when an older run is resumed, whatever text each used', () => {
    const later = new Date('2026-12-27T05:00:00Z');
    const changed = { ...profile, goal: 'מטרה אחרת' };
    const reject = [decision('1', { verdict: 'reject' })];
    for (const [runId, newer] of [['r2', profile], ['r3', changed]] as const) {
      store.runs.startRun(runId, 'p1', later);
      store.runs.completeRun(result({ runId, profile: newer, at: later, decisions: reject }));
      expect(store.matches.decidedNumbers(profile, 'r1')).toEqual(new Set(['1']));
      store.runs.completeRun(result({ at: later, decisions: reject }));
      expect(db.prepare('SELECT run_id FROM matches').pluck().get()).toBe(runId);
    }
  });

  it('reports a deadline that moved to a time that passed', () => {
    store.runs.completeRun(result());
    const later = new Date('2026-12-28T05:00:00Z');
    store.tenders.saveList([tender('1', { deadline: '2026-12-27T10:00:00.000Z' })], true, later);
    expect(store.matches.changedSinceReported(profile, later)).toMatchObject([{ before: { deadline: tender('1').deadline } }]);
  });

  it('does not let a resumed run undo a change that a later run reported', () => {
    store.runs.completeRun(result());
    const move = (deadline: string) => {
      store.tenders.saveList([tender('1', { deadline })], true, NOW);
      return store.matches.changedSinceReported(profile, NOW);
    };
    const older = move('2027-02-01T10:00:00.000Z');
    const newer = move('2027-03-01T10:00:00.000Z');
    for (const [runId, updates] of [['r3', newer], ['r2', older]] as const) {
      store.runs.startRun(runId, 'p1', NOW);
      store.runs.completeRun(result({ runId, tenders: [], decisions: [], updates }));
    }
    expect(store.matches.changedSinceReported(profile, NOW)).toEqual([]);
  });

  it('saves nothing when one decision cannot be saved', () => {
    expect(() => store.runs.completeRun(result({ decisions: [decision('1'), decision('9')] }))).toThrow(/unknown tender 9/);
    expect(store.matches.decidedNumbers(profile).size).toBe(0);
    expect(store.runs.getRun('r1')?.status).toBe('running');
  });

  it('reopens a failed run and refuses a completed or unknown one', () => {
    store.runs.reopenRun('r1');
    store.runs.failRun('r1', 'Error: x', null, NOW);
    expect(store.runs.getRun('r1')).toMatchObject({ status: 'failed', error: 'Error: x' });
    store.runs.reopenRun('r1');
    expect(store.runs.getRun('r1')).toMatchObject({ status: 'running', error: null, finishedAt: null });
    store.runs.completeRun(result());
    expect(() => store.runs.reopenRun('r1')).toThrow(/No unfinished run/);
    expect(() => store.runs.reopenRun('nope')).toThrow(/No unfinished run/);
  });

  it('stores feedback about a known tender only', () => {
    store.runs.completeRun(result());
    store.feedback.addFeedback({ publicationNumber: '1', profileId: 'p1', relevant: false, note: 'קטן מדי', source: 'person' }, NOW);
    expect(store.feedback.listFeedback('p1')).toEqual([
      { publicationNumber: '1', profileId: 'p1', relevant: false, note: 'קטן מדי', source: 'person', createdAt: NOW.toISOString() },
    ]);
    expect(() =>
      store.feedback.addFeedback({ publicationNumber: '9', profileId: 'p1', relevant: true, note: null, source: 'person' }, NOW),
    ).toThrow(/FOREIGN KEY/);
  });
});

describe('isPageMissing', () => {
  const later = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000);

  it('needs failures on two days', () => {
    store.tenders.pageFailed('1', NOW);
    store.tenders.pageFailed('1', later(1));
    expect(store.tenders.isPageMissing('1')).toBe(false);
    store.tenders.pageFailed('1', later(24));
    expect(store.tenders.isPageMissing('1')).toBe(true);
    expect(store.tenders.isPageMissing('2')).toBe(false);
  });

  it('is false for a page that was read, also when it fails later', () => {
    store.tenders.pageFailed('1', NOW);
    store.tenders.savePage(details('1'), later(24));
    store.tenders.pageFailed('1', later(48));
    store.tenders.pageFailed('1', later(72));
    expect(store.tenders.isPageMissing('1')).toBe(false);
  });
});

describe('the opinion of the person', () => {
  const say = (publicationNumber: string, relevant: boolean) =>
    store.feedback.addPersonOpinion({ publicationNumber, profileId: 'p1', relevant, note: null }, NOW);
  const later = tender('1', { deadline: '2027-02-28T10:00:00.000Z' });

  it('stops updates about a reported tender, until they change their mind', () => {
    store.runs.startRun('r1', 'p1', NOW);
    store.runs.completeRun(result());
    say('1', false);
    store.tenders.saveList([later], false, NOW);
    expect(store.matches.changedSinceReported(profile, NOW)).toEqual([]);
    say('1', true);
    expect(store.matches.changedSinceReported(profile, NOW)).toHaveLength(1);
    expect(store.feedback.personOpinions('p1')).toEqual(new Map([['1', true]]));
  });

  it('follows a rejected tender from the moment they called it relevant', () => {
    store.runs.startRun('r1', 'p1', NOW);
    store.runs.completeRun(result({ decisions: [decision('1', { verdict: 'reject' })] }));
    store.tenders.saveList([later], false, NOW);
    say('1', true);
    expect(store.matches.changedSinceReported(profile, NOW)).toEqual([]);
    store.tenders.saveList([tender('1')], false, NOW);
    expect(store.matches.changedSinceReported(profile, NOW)).toMatchObject([{ before: { deadline: later.deadline } }]);
  });

  it('shows the model only the latest one about each tender', () => {
    say('1', true);
    say('2', true);
    say('1', false);
    expect(store.feedback.recentOpinions('p1', 5)).toMatchObject([{ relevant: false }, { relevant: true }]);
    expect(store.feedback.recentOpinions('p1', 1)).toHaveLength(1);
  });
});
