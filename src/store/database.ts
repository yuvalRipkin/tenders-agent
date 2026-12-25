import { mkdirSync } from 'node:fs';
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
    -- 1 when reading its page failed the last time.
    page_failed INTEGER NOT NULL DEFAULT 0 CHECK (page_failed IN (0, 1)),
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
