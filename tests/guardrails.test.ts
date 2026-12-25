// These tests fail CI when someone removes a hard limit described in SECURITY.md.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const trackedFiles = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' })
  .split('\0')
  .filter(Boolean);

const settings = JSON.parse(readFileSync('.claude/settings.json', 'utf8')) as {
  permissions: { deny: string[]; ask: string[] };
};

describe('Claude Code permission rules', () => {
  it.each(['Read(.env)', 'Read(.env.*)', 'Bash(pnpm send*)', 'Bash(pnpm run send*)'])('denies %s', (rule) => {
    expect(settings.permissions.deny).toContain(rule);
  });

  it('asks a person before a paid run', () => {
    expect(settings.permissions.ask).toEqual(
      expect.arrayContaining(['Bash(pnpm paid*)', 'Bash(pnpm run paid*)']),
    );
  });
});

describe('CI workflows', () => {
  const workflows = trackedFiles.filter((f) => /^\.github\/workflows\/.+\.ya?ml$/.test(f));

  it('exist', () => {
    expect(workflows).not.toHaveLength(0);
  });

  it.each(workflows)('%s uses no secrets and makes no paid or sending run', (file) => {
    const text = readFileSync(file, 'utf8');
    expect(text).not.toMatch(/\bsecrets\b/);
    expect(text).not.toMatch(/\bp?npm (run )?(paid|send)/);
  });
});

describe('dependency installs', () => {
  const pnpmSettings = readFileSync('pnpm-workspace.yaml', 'utf8');

  it('wait 7 days before using a new release', () => {
    expect(pnpmSettings).toMatch(/^minimumReleaseAge: 10080$/m);
    expect(pnpmSettings).toMatch(/^minimumReleaseAgeStrict: true$/m);
  });

  it('run no unapproved install scripts', () => {
    expect(pnpmSettings).toMatch(/^strictDepBuilds: true$/m);
    expect(pnpmSettings).not.toContain('dangerouslyAllowAllBuilds');
  });

  it('use one committed lockfile, frozen in CI', () => {
    expect(trackedFiles).toContain('pnpm-lock.yaml');
    expect(trackedFiles).not.toContain('package-lock.json');
    const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
    const installs = ci.match(/\bp?npm (install|i|ci|add)\b.*/g);
    expect(installs).toEqual(['pnpm install --frozen-lockfile']);
  });
});

describe('tracked files', () => {
  it('include no .env file', () => {
    const envFiles = trackedFiles.filter((f) => /(^|\/)\.env(\.|$)/.test(f));
    expect(envFiles.filter((f) => !f.endsWith('.env.example'))).toEqual([]);
  });

  it('contain no Anthropic or OpenAI API key', () => {
    const leaks = trackedFiles.filter((f) => /\bsk-[\w-]{20,}/.test(readFileSync(f, 'utf8')));
    expect(leaks).toEqual([]);
  });
});
