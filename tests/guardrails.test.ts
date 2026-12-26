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

  it('can write only images, and only after a merge and all checks', () => {
    const text = workflows.map((file) => readFileSync(file, 'utf8')).join('\n');
    expect(text.match(/^.*: write.*$/gm)).toEqual(['      packages: write']);
    const job = text.split(/^ {2}(?=\w+:$)/m).find((part) => part.includes('packages: write'));
    expect(job).toMatch(/^publish:\n {4}if: github\.event_name == 'push'\n {4}needs: \[verify, image\]$/m);
    expect(text).toMatch(/^ {2}push:\n {4}branches: \[main\]$/m);
  });
});

describe('sending', () => {
  it('happens only in the Telegram folder and its set-up script', () => {
    const senders = trackedFiles.filter((f) => /^(src|scripts)\//.test(f) && /api\.telegram\.org|TelegramBot\b|bot\.send\(|\/telegram\//.test(readFileSync(f, 'utf8')));
    expect(senders).toEqual([
      'src/cli/schedule.ts', 'src/cli/send-telegram-test.ts', 'src/cli/send-update-failed.ts',
      'src/telegram/bot.ts', 'src/telegram/chat.ts', 'src/telegram/delivery.ts', 'src/telegram/messenger.ts', 'src/telegram/reminders.ts',
    ]);
  });
});

describe('traces for LangSmith', () => {
  it('leave only from one file, which only a run and the script for it use', () => {
    const sources = trackedFiles.filter((f) => /^(src|scripts)\//.test(f)).map((f) => ({ f, text: readFileSync(f, 'utf8') }));
    expect(sources.filter(({ text }) => /smith\.langchain\.com/.test(text)).map(({ f }) => f)).toEqual(['src/langsmith/send.ts']);
    expect(sources.filter(({ text }) => /\bsendTraces\(/.test(text)).map(({ f }) => f)).toEqual([
      'src/cli/run-agent.ts', 'src/cli/send-traces.ts', 'src/langsmith/send.ts',
    ]);
    expect(sources.filter(({ text }) => /from '(langsmith|@langchain\/core\/tracers)/.test(text))).toEqual([]);
  });
});

describe('the conversation', () => {
  it('knows no channel, and cannot read the site', () => {
    const files = trackedFiles.filter((f) => f.startsWith('src/chat/'));
    expect(files).not.toHaveLength(0);
    for (const file of files) {
      const imports = [...readFileSync(file, 'utf8').matchAll(/from '([^']+)'/g)].map((m) => m[1]).join('\n');
      expect(imports).not.toMatch(/telegram|polite-fetcher|mr-gov-il|sync\.ts|node:/);
    }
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

describe('installs of the Python service', () => {
  const settings = readFileSync('triage/pyproject.toml', 'utf8');

  it('wait 7 days before using a new release, and run no build script', () => {
    expect(settings).toMatch(/^exclude-newer = "7 days"$/m);
    expect(settings).toMatch(/^no-build = true$/m);
    expect(settings).not.toMatch(/exclude-newer-package|no-build-package|no-binary/);
  });

  it('use one committed lockfile, frozen in CI and in the image', () => {
    expect(trackedFiles).toContain('triage/uv.lock');
    for (const file of ['.github/workflows/ci.yml', 'triage/Dockerfile', 'package.json']) {
      const text = readFileSync(file, 'utf8');
      expect(text).not.toMatch(/\bpip3? install (?!uv==)|\buv (add|lock|pip)\b/);
      for (const sync of text.match(/\buv sync\b.*/g) ?? []) expect(sync).toContain('--locked');
    }
  });
});

describe('tracked files', () => {
  it('include no .env file', () => {
    const envFiles = trackedFiles.filter((f) => /(^|\/)\.env(\.|$)/.test(f));
    expect(envFiles.filter((f) => !f.endsWith('.env.example'))).toEqual([]);
  });

  it('contain no key of Anthropic, OpenAI or LangSmith, and no Telegram bot token', () => {
    const leaks = trackedFiles.filter((f) => /\bsk-[\w-]{20,}|\blsv2_[\w-]{20,}|\b\d{6,}:[\w-]{30,}/.test(readFileSync(f, 'utf8')));
    expect(leaks).toEqual([]);
  });
});
