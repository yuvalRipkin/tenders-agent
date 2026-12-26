// These tests fail CI when the web app could change the agent, or skips the install rules in SECURITY.md.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BUSINESS_TYPES as AGENT_TYPES } from '../src/tender/business-type.ts';
import { BUSINESS_TYPES } from '../web/src/business-types.ts';

const read = (file: string) => readFileSync(file, 'utf8');
const rules = (file: string) => read(file).split('\n').filter((line) => /^(minimumReleaseAge|strictDepBuilds|allowBuilds|dangerously)/.test(line));

describe('the web app', () => {
  it('installs with the rules of the main package, from its own lockfile', () => {
    expect(rules('web/pnpm-workspace.yaml')).toEqual(rules('pnpm-workspace.yaml'));
    expect(existsSync('web/pnpm-lock.yaml')).toBe(true);
    const { scripts, packageManager } = JSON.parse(read('package.json')) as { scripts: Record<string, string>; packageManager: string };
    expect(scripts['web:verify']).toBe('cd web && pnpm install --frozen-lockfile && pnpm run verify');
    expect((JSON.parse(read('web/package.json')) as { packageManager: string }).packageManager).toBe(packageManager);
  });

  it('enters no image, and a change only there publishes none', () => {
    expect(read('.dockerignore')).not.toMatch(/^!web/m);
    const publish = read('.github/workflows/ci.yml').split(/^ {2}publish:$/m)[1];
    expect(publish).toContain("git diff --quiet \"$published\" HEAD -- . ':!web'");
  });

  it('has the same types of business as the agent', () => {
    const names = Object.entries(AGENT_TYPES).map(([key, { en, he }]) => [key, { en, he }]);
    expect(Object.fromEntries(names)).toEqual(BUSINESS_TYPES);
  });
});
