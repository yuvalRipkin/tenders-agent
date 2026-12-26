import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { copyDatabase, isFromNewerVersion } from './database.ts';

const MOST_COPIES = 3;
/** The newer data, after an older copy was put back. */
const REPLACED = 'replaced';

export interface Backups {
  /** The database first, and then other files that belong to it. */
  files: readonly string[];
  folder: string;
}

/** Copies the files under a name, also while the agent works, and deletes the oldest copies. */
export function saveBackup({ files, folder }: Backups, name: string): void {
  const copy = path.join(folder, name);
  const unfinished = `${copy}.new`;
  rmSync(unfinished, { recursive: true, force: true });
  mkdirSync(unfinished, { recursive: true });
  for (const file of files.filter((f) => existsSync(f))) copyDatabase(file, path.join(unfinished, path.basename(file)));
  rmSync(copy, { recursive: true, force: true });
  renameSync(unfinished, copy);
  const age = (entry: string) => statSync(path.join(folder, entry)).mtimeMs;
  readdirSync(folder).filter((entry) => !entry.startsWith(REPLACED)).sort((a, b) => age(b) - age(a))
    .slice(MOST_COPIES).forEach((entry) => rmSync(path.join(folder, entry), { recursive: true }));
}

/**
 * Puts a copy back, but only when a newer version of the program changed the tables. No other program may
 * use the files. When it is cut off, it can be run again. Says whether it did anything.
 */
export function restoreIfNeeded({ files, folder }: Backups, name: string, now = new Date()): boolean {
  const [database] = files as [string, ...string[]];
  const restored = (file: string) => `${file}.restored`;
  const wasCutOff = !existsSync(database) && existsSync(restored(database));
  if (!wasCutOff) {
    if (!isFromNewerVersion(database)) return false;
    const saved = (file: string) => path.join(folder, name, path.basename(file));
    if (!existsSync(saved(database))) throw new Error(`There is no copy of the database from before the update to ${name}`);
    // Everything that needs space on the disk comes first.
    for (const file of files) {
      rmSync(restored(file), { force: true });
      if (existsSync(saved(file))) copyFileSync(saved(file), restored(file));
    }
  }
  const replaced = path.join(folder, `${REPLACED}-${now.toISOString().replaceAll(':', '-')}`);
  mkdirSync(replaced, { recursive: true });
  // The database goes last, because it says whether this has to be done.
  for (const file of files.toReversed()) {
    // SQLite keeps the newest changes beside the file.
    for (const part of [file, `${file}-wal`, `${file}-shm`]) {
      if (existsSync(part) && (!wasCutOff || existsSync(restored(file)))) renameSync(part, path.join(replaced, path.basename(part)));
    }
    if (existsSync(restored(file))) renameSync(restored(file), file);
  }
  return true;
}
