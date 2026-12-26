import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

/**
 * Each entry runs once, in order. Never edit an entry that was merged: add a new one, because
 * databases that already ran it will not run it again.
 */
const MIGRATIONS = [
  `
  CREATE TABLE runs (
    id TEXT PRIMARY KEY,
    profile_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed')),
    started_at TEXT NOT NULL,
    finished_at TEXT,
    error TEXT,
    metrics TEXT,
    report TEXT
  ) STRICT;

  CREATE TABLE tenders (
    publication_number TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    type TEXT,
    publisher TEXT NOT NULL,
    status TEXT NOT NULL,
    status_text TEXT NOT NULL,
    procedure_number TEXT,
    published_on TEXT,
    updated_on TEXT,
    deadline TEXT,
    url TEXT NOT NULL,
    -- When reading its page failed. Null when it was read since, or never failed.
    page_failed_at TEXT,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL
  ) STRICT;

  -- One decision per tender and profile. The status and deadline are the ones it was based on,
  -- so that a later change can be noticed.
  CREATE TABLE matches (
    publication_number TEXT NOT NULL REFERENCES tenders,
    profile_id TEXT NOT NULL,
    -- Which text of the profile it was judged by. See profileVersion().
    profile_version TEXT NOT NULL,
    run_id TEXT NOT NULL REFERENCES runs,
    verdict TEXT NOT NULL CHECK (verdict IN ('match', 'reject', 'unclear')),
    score INTEGER NOT NULL CHECK (score BETWEEN 0 AND 100),
    confidence REAL NOT NULL CHECK (confidence BETWEEN 0 AND 1),
    reason TEXT NOT NULL,
    decided_by TEXT NOT NULL CHECK (decided_by IN ('evaluate', 'investigate')),
    status TEXT NOT NULL,
    deadline TEXT,
    decided_at TEXT NOT NULL,
    PRIMARY KEY (publication_number, profile_id)
  ) STRICT;

  CREATE TABLE feedback (
    id INTEGER PRIMARY KEY,
    publication_number TEXT NOT NULL REFERENCES tenders,
    profile_id TEXT NOT NULL,
    relevant INTEGER NOT NULL CHECK (relevant IN (0, 1)),
    note TEXT,
    created_at TEXT NOT NULL
  ) STRICT;
  `,
  `
  -- The fields of the last list that showed the tender, to notice when the list shows a change.
  ALTER TABLE tenders ADD COLUMN listed TEXT;
  -- When a whole list no longer showed it. Null while it is listed.
  ALTER TABLE tenders ADD COLUMN delisted_at TEXT;
  -- What the model was shown. See fingerprint(). A decision from before this column is made again.
  ALTER TABLE matches ADD COLUMN seen TEXT NOT NULL DEFAULT '';

  -- What only the page of a tender shows.
  CREATE TABLE tender_details (
    publication_number TEXT PRIMARY KEY REFERENCES tenders,
    submission_opens_at TEXT,
    topics TEXT NOT NULL,
    documents TEXT NOT NULL,
    problems TEXT NOT NULL,
    -- What the list showed when the page was read.
    listed TEXT NOT NULL,
    read_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE syncs (
    id INTEGER PRIMARY KEY,
    -- completed: the list was read, maybe not to its end. failed: nothing was read.
    status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed')),
    started_at TEXT NOT NULL,
    finished_at TEXT,
    error TEXT,
    metrics TEXT
  ) STRICT;
  `,
  `
  -- 1 when the daily schedule started it. Only such a run is tried again by itself.
  ALTER TABLE runs ADD COLUMN automatic INTEGER NOT NULL DEFAULT 0 CHECK (automatic IN (0, 1));
  ALTER TABLE runs ADD COLUMN attempts INTEGER NOT NULL DEFAULT 1;
  -- The most that the last request can have cost, until the saved state of the run counts it.
  ALTER TABLE runs ADD COLUMN pending_usd REAL NOT NULL DEFAULT 0;
  -- The profile and limits it started with, for a run that failed before its state was saved.
  ALTER TABLE runs ADD COLUMN input TEXT;
  `,
  `
  -- Days in UTC whose daily work is settled, and whose alert was sent when it needed one. See checkDays().
  CREATE TABLE day_checks (
    day TEXT PRIMARY KEY,
    result TEXT NOT NULL,
    checked_at TEXT NOT NULL
  ) STRICT;

  -- What a person answered about sending the report of a run. The first answer counts.
  CREATE TABLE report_answers (
    run_id TEXT PRIMARY KEY REFERENCES runs,
    approved INTEGER NOT NULL CHECK (approved IN (0, 1)),
    answered_at TEXT NOT NULL
  ) STRICT;
  `,
  `
  -- Who gave the feedback. Another agent is not Yuval: never mix the two when measuring accuracy.
  ALTER TABLE feedback ADD COLUMN source TEXT NOT NULL DEFAULT 'person' CHECK (source IN ('person', 'agent'));

  -- One opinion of an agent per tender and profile, so that repeating it cannot fill the disk.
  CREATE UNIQUE INDEX feedback_of_agents ON feedback (publication_number, profile_id) WHERE source = 'agent';
  `,
  `
  -- Tenders a model was asked about without a decision. The next run asks about the others first.
  CREATE TABLE undecided (
    publication_number TEXT NOT NULL REFERENCES tenders,
    profile_id TEXT NOT NULL,
    evaluated_at TEXT NOT NULL,
    -- Null when it did not get a closer look yet.
    investigated_at TEXT,
    PRIMARY KEY (publication_number, profile_id)
  ) STRICT;
  `,
  `
  -- The trace of each run. See src/graph/trace.ts.
  CREATE TABLE run_events (
    id INTEGER PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES runs,
    -- The step that made this call. Null for a step and for a choice.
    step_id INTEGER REFERENCES run_events,
    kind TEXT NOT NULL CHECK (kind IN ('step', 'model', 'tool', 'choice')),
    name TEXT NOT NULL,
    started_at TEXT NOT NULL,
    -- Null when it never ended, because the process was killed.
    ms INTEGER,
    cost_usd REAL NOT NULL DEFAULT 0,
    error TEXT,
    data TEXT NOT NULL DEFAULT '{}'
  ) STRICT;
  CREATE INDEX run_events_by_run ON run_events (run_id);
  `,
  `
  -- One message with deadline reminders. See the class DeadlineReminders.
  CREATE TABLE reminder_batches (
    id INTEGER PRIMARY KEY,
    created_at TEXT NOT NULL,
    -- When the bot asked whether to send it. Null when it did not ask.
    asked_at TEXT,
    -- What a person answered, also null when nobody was asked. The first answer counts.
    approved INTEGER CHECK (approved IN (0, 1)),
    -- When it was sent, or when nothing in it was worth sending any more.
    closed_at TEXT
  ) STRICT;

  -- A tender is in one batch for each deadline and stage, so no reminder repeats.
  CREATE TABLE reminders (
    publication_number TEXT NOT NULL REFERENCES tenders,
    deadline TEXT NOT NULL,
    stage TEXT NOT NULL CHECK (stage IN ('week', 'last')),
    batch_id INTEGER NOT NULL REFERENCES reminder_batches,
    -- 1 when a message with it was sent.
    sent INTEGER NOT NULL DEFAULT 0 CHECK (sent IN (0, 1)),
    PRIMARY KEY (publication_number, deadline, stage)
  ) STRICT;

  -- Tenders of earlier reports that the report of a run showed again, because they changed.
  CREATE TABLE report_updates (
    run_id TEXT NOT NULL REFERENCES runs,
    publication_number TEXT NOT NULL REFERENCES tenders,
    PRIMARY KEY (publication_number, run_id)
  ) STRICT;
  `,
  `
  -- What the person wrote and what the agent answered. Also counts what each question cost.
  CREATE TABLE chat_turns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    channel TEXT NOT NULL,
    profile_id TEXT NOT NULL,
    -- The id of the message in its channel, so that a message that arrives twice is answered once.
    message_id TEXT,
    -- The date in Israel, for the limit of a day.
    day TEXT NOT NULL,
    asked_at TEXT NOT NULL,
    message TEXT NOT NULL,
    cost_usd REAL NOT NULL DEFAULT 0,
    -- The most that a request can have cost whose answer did not arrive.
    pending_usd REAL NOT NULL DEFAULT 0,
    reply TEXT,
    replied_at TEXT,
    -- Publication numbers in the order the reply shows them.
    shown TEXT NOT NULL DEFAULT '[]',
    -- More numbers that answer the question, for when the person asks for the rest.
    rest TEXT NOT NULL DEFAULT '[]',
    -- How many parts of the reply reached the person. -1 when all did, -2 when it was given up.
    delivered INTEGER NOT NULL DEFAULT 0,
    delivered_at TEXT,
    -- 1 once something else was sent in the channel after the reply, such as a question about a report.
    followed INTEGER NOT NULL DEFAULT 0 CHECK (followed IN (0, 1)),
    UNIQUE (channel, message_id)
  ) STRICT;

  -- Changes to a profile that the agent proposed. One counts only after the person accepted it.
  CREATE TABLE profile_changes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    turn_id INTEGER NOT NULL REFERENCES chat_turns,
    profile_id TEXT NOT NULL,
    before TEXT NOT NULL,
    after TEXT NOT NULL,
    -- The profile file at that time, to notice when it was edited later.
    file TEXT NOT NULL,
    accepted INTEGER CHECK (accepted IN (0, 1)),
    answered_at TEXT
  ) STRICT;
  `,
  `
  -- The first failure since the page was last read. See isPageMissing().
  ALTER TABLE tenders ADD COLUMN page_first_failed_at TEXT;
  UPDATE tenders SET page_first_failed_at = page_failed_at;
  `,
  `
  -- Questions about the documents of tenders, and tender cards. Each one is paid for.
  CREATE TABLE triage_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    publication_number TEXT NOT NULL REFERENCES tenders,
    kind TEXT NOT NULL CHECK (kind IN ('card', 'question')),
    -- Whose facts a card compares with.
    company_id TEXT CHECK ((kind = 'card') = (company_id IS NOT NULL)),
    question TEXT CHECK ((kind = 'question') = (question IS NOT NULL)),
    -- JSON, as src/tender/card.ts describes it.
    result TEXT,
    error TEXT,
    -- The highest cost until the request ends.
    cost_usd REAL NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT
  ) STRICT;
  CREATE INDEX triage_requests_by_tender ON triage_requests (publication_number, kind);
  `,
  `
  -- One more kind of request: the dates and papers of a tender. SQLite cannot change a CHECK, so the table is made again.
  CREATE TABLE new_triage_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    publication_number TEXT NOT NULL REFERENCES tenders,
    kind TEXT NOT NULL CHECK (kind IN ('card', 'question', 'dates_and_papers')),
    company_id TEXT CHECK ((kind = 'card') = (company_id IS NOT NULL)),
    question TEXT CHECK ((kind = 'question') = (question IS NOT NULL)),
    result TEXT,
    error TEXT,
    cost_usd REAL NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT
  ) STRICT;
  INSERT INTO new_triage_requests
    SELECT id, publication_number, kind, company_id, question, result, error, cost_usd, started_at, finished_at FROM triage_requests;
  DROP TABLE triage_requests;
  ALTER TABLE new_triage_requests RENAME TO triage_requests;
  CREATE INDEX triage_requests_by_tender ON triage_requests (publication_number, kind);
  `,
  `
  -- The last event of each run that was sent to LangSmith. A run that was resumed since has newer ones.
  CREATE TABLE sent_traces (
    run_id TEXT PRIMARY KEY REFERENCES runs,
    last_event_id INTEGER NOT NULL,
    sent_at TEXT NOT NULL
  ) STRICT;
  `,
  `
  -- The types of business of a tender, shared by all profiles. See src/tender/business-type.ts.
  CREATE TABLE tender_types (
    publication_number TEXT PRIMARY KEY REFERENCES tenders,
    -- A JSON list, the main type first. Empty when the model could not tell.
    types TEXT NOT NULL,
    -- What the model was shown, and the list of types. See sortingFingerprint().
    seen TEXT NOT NULL,
    sorted_at TEXT NOT NULL
  ) STRICT;
  `,
  `
  -- A change can now be of the profile, of the facts of the company, or of both, with one yes. A part that does not change is null.
  CREATE TABLE new_profile_changes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    turn_id INTEGER NOT NULL REFERENCES chat_turns,
    profile_id TEXT NOT NULL,
    before TEXT,
    after TEXT,
    -- The profile file at that time, to notice when it was edited later.
    file TEXT,
    company_before TEXT,
    company_after TEXT,
    accepted INTEGER CHECK (accepted IN (0, 1)),
    answered_at TEXT,
    CHECK ((before IS NULL) = (after IS NULL) AND (before IS NULL) = (file IS NULL)),
    CHECK ((company_before IS NULL) = (company_after IS NULL)),
    CHECK (after IS NOT NULL OR company_after IS NOT NULL)
  ) STRICT;
  INSERT INTO new_profile_changes (id, turn_id, profile_id, before, after, file, accepted, answered_at)
    SELECT id, turn_id, profile_id, before, after, file, accepted, answered_at FROM profile_changes;
  DROP TABLE profile_changes;
  ALTER TABLE new_profile_changes RENAME TO profile_changes;
  `,
  `
  -- Two businesses can both know a tender, and each gets its own reminder. Until now there was one, so
  -- a batch belongs to the profile that its tenders were reported for.
  ALTER TABLE reminder_batches ADD COLUMN profile_id TEXT NOT NULL DEFAULT '';
  UPDATE reminder_batches SET profile_id = coalesce(
    (SELECT m.profile_id FROM reminders r JOIN matches m USING (publication_number)
     JOIN report_answers a ON a.run_id = m.run_id AND a.approved = 1
     WHERE r.batch_id = reminder_batches.id AND m.verdict <> 'reject'
     -- A person can have tried another profile by hand, so the one of the schedule comes first.
     GROUP BY m.profile_id
     ORDER BY count(*) DESC, (SELECT sum(automatic) FROM runs WHERE profile_id = m.profile_id) DESC, m.profile_id LIMIT 1),
    (SELECT profile_id FROM runs ORDER BY automatic DESC, started_at DESC LIMIT 1), '');

  CREATE TABLE new_reminders (
    profile_id TEXT NOT NULL,
    publication_number TEXT NOT NULL REFERENCES tenders,
    deadline TEXT NOT NULL,
    stage TEXT NOT NULL CHECK (stage IN ('week', 'last')),
    batch_id INTEGER NOT NULL REFERENCES reminder_batches,
    -- 1 when a message with it was sent.
    sent INTEGER NOT NULL DEFAULT 0 CHECK (sent IN (0, 1)),
    PRIMARY KEY (profile_id, publication_number, deadline, stage)
  ) STRICT;
  INSERT INTO new_reminders (profile_id, publication_number, deadline, stage, batch_id, sent)
    SELECT b.profile_id, r.publication_number, r.deadline, r.stage, r.batch_id, r.sent
    FROM reminders r JOIN reminder_batches b ON b.id = r.batch_id;
  DROP TABLE reminders;
  ALTER TABLE new_reminders RENAME TO reminders;

  -- The profiles that a day in UTC needed a run for. checked is 1 when it is known how that ended, and
  -- the alert was sent when it needed one.
  CREATE TABLE day_profiles (
    day TEXT NOT NULL,
    profile_id TEXT NOT NULL,
    checked INTEGER NOT NULL DEFAULT 0 CHECK (checked IN (0, 1)),
    PRIMARY KEY (day, profile_id)
  ) STRICT;
  INSERT INTO day_profiles (day, profile_id, checked)
    SELECT DISTINCT c.day, r.profile_id, 1 FROM day_checks c JOIN runs r ON substr(r.started_at, 1, 10) = c.day;

  -- The business that a channel talks about, when the person chose one. See the class Businesses.
  CREATE TABLE chosen_businesses (
    channel TEXT PRIMARY KEY,
    profile_id TEXT NOT NULL
  ) STRICT;
  `,
];

/** Opens the database, creates it when missing, and brings its tables up to date. */
export function openDatabase(file: string): Database.Database {
  if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  try {
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    const migrate = db.transaction(() => {
      const version = db.pragma('user_version', { simple: true }) as number;
      if (version > MIGRATIONS.length) {
        throw new Error(`${file} was written by a newer version of this program`);
      }
      for (const sql of MIGRATIONS.slice(version)) db.exec(sql);
      db.pragma(`user_version = ${MIGRATIONS.length}`);
    });
    migrate.immediate();
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** True when `openDatabase` would change the tables of this file. */
export function needsMigration(file: string): boolean {
  if (!existsSync(file)) return false;
  const db = new Database(file, { readonly: true });
  try {
    return (db.pragma('user_version', { simple: true }) as number) < MIGRATIONS.length;
  } finally {
    db.close();
  }
}

/** True when `openDatabase` refuses this file, because a newer version of this program changed its tables. */
export function isFromNewerVersion(file: string): boolean {
  if (!existsSync(file)) return false;
  const db = new Database(file, { readonly: true });
  try {
    return (db.pragma('user_version', { simple: true }) as number) > MIGRATIONS.length;
  } finally {
    db.close();
  }
}

/** Copies a database to a new file, also while a program works with it. */
export function copyDatabase(file: string, copy: string): void {
  const db = new Database(file, { readonly: true });
  try {
    db.prepare('VACUUM INTO ?').run(copy);
  } finally {
    db.close();
  }
}

/** Fails when `openDatabase` could not open this file. It works on a copy, so the file stays as it is. */
export function tryMigration(file: string): void {
  if (!existsSync(file)) return;
  const folder = mkdtempSync(path.join(tmpdir(), 'migration-'));
  try {
    const copy = path.join(folder, 'copy.sqlite');
    copyDatabase(file, copy);
    openDatabase(copy).close();
  } finally {
    rmSync(folder, { recursive: true });
  }
}

/**
 * Opens an existing database without the right to change it. It creates no table, so it refuses a
 * database that an older or newer version of this program wrote.
 */
export function openForReading(file: string): Database.Database {
  if (!existsSync(file)) throw new Error(`There is no ${file} yet. Start the agent once, or sync`);
  const db = new Database(file, { readonly: true });
  const version = db.pragma('user_version', { simple: true }) as number;
  if (version === MIGRATIONS.length) return db;
  db.close();
  throw new Error(
    version > MIGRATIONS.length
      ? `${file} was written by a newer version of this program`
      : `${file} was written by an older version of this program. Start the agent once to update it`,
  );
}
