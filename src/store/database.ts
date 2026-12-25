import { existsSync, mkdirSync } from 'node:fs';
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
  -- Who gave the feedback. Another agent is not Yuval: never mix the two when measuring accuracy.
  ALTER TABLE feedback ADD COLUMN source TEXT NOT NULL DEFAULT 'person' CHECK (source IN ('person', 'agent'));

  -- One opinion of an agent per tender and profile, so that repeating it cannot fill the disk.
  CREATE UNIQUE INDEX feedback_of_agents ON feedback (publication_number, profile_id) WHERE source = 'agent';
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
