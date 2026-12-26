import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { takeDuty } from '../../src/daily/handover.ts';
import { createLogger } from '../../src/log.ts';
import { needsMigration, openDatabase, tryMigration } from '../../src/store/database.ts';

let dir: string;
let databaseFile: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'handover-'));
  databaseFile = path.join(dir, 'agent.sqlite');
  openDatabase(databaseFile).close();
});
afterEach(() => rmSync(dir, { recursive: true }));

const deps = (sleep: () => Promise<unknown>, handOver = new AbortController().signal) =>
  ({ databaseFile, sleep, handOver, log: createLogger({ write: () => undefined }) });
const never = () => Promise.reject(new Error('it should not wait'));

describe('takeDuty', () => {
  it('waits until the old container gives the duty up', async () => {
    const release = await takeDuty('messages', deps(never));
    let looks = 0;
    const next = await takeDuty('messages', deps(() => {
      looks += 1;
      if (looks === 3) release?.();
      return Promise.resolve();
    }));
    expect(looks).toBe(3);
    next?.();
  });

  it('gives messages to the new container while the old one still does the daily work', async () => {
    const daily = await takeDuty('daily', deps(never));
    const messages = await takeDuty('messages', deps(never));
    expect(messages).not.toBeNull();
    daily?.();
    messages?.();
  });

  it('gives nothing to a container that has to hand over itself', async () => {
    const release = await takeDuty('daily', deps(never));
    const handOver = new AbortController();
    expect(await takeDuty('daily', deps(() => Promise.resolve(handOver.abort()), handOver.signal))).toBeNull();
    release?.();
  });
});

describe('the database before a handover', () => {
  const setVersion = (change: (version: number) => number) => {
    const db = new Database(databaseFile);
    db.pragma(`user_version = ${change(db.pragma('user_version', { simple: true }) as number)}`);
    db.close();
  };

  it('is not changed by the check', () => {
    // The step before the last one fails when it is done twice.
    setVersion((version) => version - 2);
    expect(needsMigration(databaseFile)).toBe(true);
    expect(() => tryMigration(databaseFile)).toThrow(/already exists/);
    expect(needsMigration(databaseFile)).toBe(true);
  });

  it('is refused when a newer version wrote it, and accepted when it is up to date or missing', () => {
    expect(needsMigration(databaseFile)).toBe(false);
    tryMigration(databaseFile);
    tryMigration(path.join(dir, 'missing.sqlite'));
    setVersion((version) => version + 1);
    expect(() => tryMigration(databaseFile)).toThrow(/newer version/);
  });
});
