import { realpathSync } from 'node:fs';
import Database from 'better-sqlite3';

/**
 * Lets one agent run at a time work with a database. Two overlapping runs would not see each
 * other's decisions, and could both report the same tender.
 *
 * SQLite holds the lock, because the system releases it when a process crashes. Returns the
 * function that releases it.
 */
export function lockRuns(databaseFile: string): () => void {
  // The real path, so that a run that opens the database through a link gets the same lock.
  const file = databaseFile === ':memory:' ? databaseFile : `${realpathSync(databaseFile)}.run-lock`;
  const lock = new Database(file, { timeout: 0 });
  try {
    lock.exec('BEGIN EXCLUSIVE');
  } catch (error) {
    lock.close();
    if ((error as { code?: string }).code === 'SQLITE_BUSY') {
      throw new Error('Another run is still working with this database', { cause: error });
    }
    throw error;
  }
  return () => lock.close();
}
