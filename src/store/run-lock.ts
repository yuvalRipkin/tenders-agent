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
  return lock(databaseFile, 'run-lock', 'Another run is still working with this database');
}

/** Lets one sync at a time work with a database. It does not wait for a run, nor a run for it. */
export function lockSync(databaseFile: string): () => void {
  return lock(databaseFile, 'sync-lock', 'Another sync is still working with this database');
}

/** Work that only one container may take on. During an update there are two (see DESIGN.md, Update without a stop). */
export type Duty = 'daily' | 'messages';

/** Gives null when another process has this duty. */
export function tryDuty(databaseFile: string, duty: Duty): (() => void) | null {
  try {
    return lock(databaseFile, `${duty}-duty`, 'held', 0);
  } catch (error) {
    if ((error as Error).message === 'held') return null;
    throw error;
  }
}

export const isRunWorking = (databaseFile: string) => isHeld(databaseFile, 'run-lock');
export const isSyncWorking = (databaseFile: string) => isHeld(databaseFile, 'sync-lock');

/** Takes the lock for a moment. So `lock` waits a little, or this could stop a run that starts just now. */
function isHeld(databaseFile: string, name: string): boolean {
  try {
    lock(databaseFile, name, 'held', 0)();
    return false;
  } catch (error) {
    if ((error as Error).message === 'held') return true;
    throw error;
  }
}

function lock(databaseFile: string, name: string, busy: string, waitMs = 300): () => void {
  // The real path, so that a run that opens the database through a link gets the same lock.
  const file = databaseFile === ':memory:' ? databaseFile : `${realpathSync(databaseFile)}.${name}`;
  const held = new Database(file, { timeout: waitMs });
  try {
    held.exec('BEGIN EXCLUSIVE');
  } catch (error) {
    held.close();
    if ((error as { code?: string }).code === 'SQLITE_BUSY') {
      throw new Error(busy, { cause: error });
    }
    throw error;
  }
  return () => held.close();
}
