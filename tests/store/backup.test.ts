import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { restoreIfNeeded, saveBackup, type Backups } from '../../src/store/backup.ts';
import { openDatabase } from '../../src/store/database.ts';

let dir: string;
let backups: Backups;
let db: Database.Database;
const add = (title: string) => db.prepare('INSERT INTO notes VALUES (?)').run(title);
const notes = () => db.prepare('SELECT title FROM notes').pluck().all();
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'backup-'));
  backups = { files: [path.join(dir, 'agent.sqlite'), path.join(dir, 'checkpoints.sqlite')], folder: path.join(dir, 'backups') };
  db = openDatabase(backups.files[0]!);
  db.exec('CREATE TABLE notes (title TEXT)');
  add('before');
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true });
});

it('puts a copy back when a newer version changed the tables, and keeps the newer data', () => {
  // The database stays open, as it is during an update.
  saveBackup(backups, 'a');
  add('after');
  db.pragma('user_version = 9999');
  db.close();
  expect(restoreIfNeeded(backups, 'a')).toBe(true);
  db = openDatabase(backups.files[0]!);
  expect(notes()).toEqual(['before']);
  const replaced = readdirSync(backups.folder).find((entry) => entry.startsWith('replaced'));
  expect(existsSync(path.join(backups.folder, replaced!, 'agent.sqlite'))).toBe(true);
});

it('leaves the data as it is when this version can read it', () => {
  saveBackup(backups, 'a');
  add('after');
  expect(restoreIfNeeded(backups, 'a')).toBe(false);
  expect(notes()).toEqual(['before', 'after']);
});

it('changes nothing when there is no copy', () => {
  db.pragma('user_version = 9999');
  expect(() => restoreIfNeeded(backups, 'a')).toThrow(/no copy/);
  expect(notes()).toEqual(['before']);
});

it('goes on after it was cut off between the two renames', () => {
  saveBackup(backups, 'a');
  db.close();
  rmSync(backups.files[0]!);
  copyFileSync(path.join(backups.folder, 'a', 'agent.sqlite'), `${backups.files[0]}.restored`);
  expect(restoreIfNeeded(backups, 'a')).toBe(true);
  db = openDatabase(backups.files[0]!);
  expect(notes()).toEqual(['before']);
});

it('keeps the 3 newest copies', () => {
  ['a', 'b', 'c', 'd'].forEach((name, i) => {
    saveBackup(backups, name);
    utimesSync(path.join(backups.folder, name), i, i);
  });
  // The dates of a to d are in 1970, so this one is the newest.
  saveBackup(backups, 'e');
  expect(readdirSync(backups.folder).sort()).toEqual(['c', 'd', 'e']);
});
