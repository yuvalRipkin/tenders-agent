import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { lockRuns } from '../../src/store/run-lock.ts';

it('gives a database one lock, also through a link, until it is released', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lock-'));
  const file = path.join(dir, 'agent.sqlite');
  const link = path.join(dir, 'link.sqlite');
  writeFileSync(file, '');
  symlinkSync(file, link);
  const release = lockRuns(file);
  expect(() => lockRuns(link)).toThrow(/Another run is still working/);
  release();
  lockRuns(link)();
  rmSync(dir, { recursive: true });
});
