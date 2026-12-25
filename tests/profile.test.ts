import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadProfile } from '../src/profile.ts';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'profile-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true });
});

function write(content: unknown): string {
  const file = path.join(dir, 'profile.json');
  writeFileSync(file, JSON.stringify(content));
  return file;
}

describe('loadProfile', () => {
  it.each(readdirSync('profiles'))('reads profiles/%s, named after its id', (name) => {
    expect(`${loadProfile(`profiles/${name}`).id}.json`).toBe(name);
  });

  it('needs no exclusions', () => {
    expect(loadProfile(write({ id: 'a', goal: 'b', description: 'c' })).exclusions).toEqual([]);
  });

  it.each([
    [{ id: 'a', goal: ' ', description: 'c' }, /goal/],
    [{ id: 'a', goal: 'b', description: 'c', exclusion: ['x'] }, /exclusion/],
  ])('says what is wrong in %o', (content, message) => {
    expect(() => loadProfile(write(content))).toThrow(message);
  });
});
