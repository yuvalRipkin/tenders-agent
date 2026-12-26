import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadBusinesses, loadProfile, nameAmong } from '../src/profile.ts';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'profile-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true });
});

function write(content: unknown, name = 'profile.json'): string {
  const file = path.join(dir, name);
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

describe('loadBusinesses', () => {
  const profile = (id: string, more: object = {}) => write({ id, goal: 'b', description: 'c', ...more }, `${id}.json`);

  it('reads one file or several, in their order, and keeps the name away from the profile', () => {
    expect(loadBusinesses('profiles/software.json').map((b) => b.name)).toEqual(['תוכנה']);
    const two = loadBusinesses(' profiles/training.json, profiles/software.json ,');
    expect(two.map((b) => b.file)).toEqual(['profiles/training.json', 'profiles/software.json']);
    expect(two[0].profile).not.toHaveProperty('name');
    expect(loadBusinesses(profile('a'))[0].name).toBe('a');
  });

  it('refuses a list that is empty, too long or not clear', () => {
    expect(() => loadBusinesses(' ,')).toThrow('names no file');
    expect(() => loadBusinesses('profiles/software.json,profiles/software.json')).toThrow('both be called "תוכנה"');
    expect(() => loadBusinesses([profile('a', { name: 'Same' }), profile('b', { name: 'same' })].join())).toThrow('both be called "same"');
    // The person could not say which one they mean.
    expect(() => loadBusinesses([profile('a-b', { name: 'Courses' }), profile('c', { name: 'A b' })].join())).toThrow('both be called "a b"');
    expect(() => loadBusinesses(['a', 'b', 'c', 'd', 'e', 'f'].map((id) => profile(id)).join())).toThrow('at most 5');
    expect(() => loadBusinesses(profile('a', { name: '<b>' }))).toThrow(/name/);
  });

  it('names a business only when there is another one', () => {
    const [one, two] = [loadBusinesses('profiles/software.json'), loadBusinesses('profiles/software.json,profiles/training.json')];
    expect([nameAmong(one, 'software'), nameAmong(one, 'old'), nameAmong(two, 'software')]).toEqual([null, 'old', 'תוכנה']);
  });
});
