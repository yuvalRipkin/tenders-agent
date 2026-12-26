// These tests fail CI when the image could carry a key or skip the install rules in SECURITY.md.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const lines = (file: string) =>
  readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() && !line.startsWith('#'));

describe('Docker image', () => {
  it('takes in only listed files', () => {
    const [first, ...allowed] = lines('.dockerignore');
    expect(first).toBe('*');
    expect(allowed).toEqual(['!package.json', '!pnpm-lock.yaml', '!pnpm-workspace.yaml', '!src', '!profiles', '!companies']);
  });

  it('installs from the lockfile, with the pnpm settings, on a pinned base', () => {
    const text = lines('Dockerfile').join('\n');
    expect(text.match(/\bp?npm (install|i|ci|add)\b.*/g)).toEqual(['pnpm install --frozen-lockfile --prod']);
    expect(text).toMatch(/COPY .*pnpm-lock\.yaml.*pnpm-workspace\.yaml/);
    expect(text).toMatch(/^FROM node:22-slim@sha256:[0-9a-f]{64} AS base$/m);
  });

  it.each(['Dockerfile', 'compose.yaml', 'triage/Dockerfile'])('%s sets no key', (file) => {
    // One line without a value: Compose passes on the key of the host.
    const text = lines(file).filter((line) => line !== '      - OPENAI_API_KEY').join('\n');
    expect(text).not.toMatch(/API_KEY|TELEGRAM|LANGSMITH/);
  });

  const service = (name: string) => lines('compose.yaml').join('\n').split(new RegExp(`^ {2}${name}:$`, 'm'))[1]?.split(/^ {0,2}\S/m)[0];

  it('gives the triage service one key, the documents for reading only, and no port or database', () => {
    const triage = service('triage');
    expect(triage).toMatch(/^ {4}environment:\n {6}- OPENAI_API_KEY$/m);
    expect(triage?.match(/^ {6}- \w+:\/.*$/gm)).toEqual(['      - documents:/documents:ro', '      - library:/library']);
    expect(triage).not.toMatch(/env_file|ports|- data:/);
    expect(service('agent')).not.toMatch(/ports/);
  });

  it('builds the triage service from listed files, on pinned bases', () => {
    const [first, ...allowed] = lines('triage/.dockerignore');
    expect([first, allowed]).toEqual(['*', ['!pyproject.toml', '!uv.lock', '!triage/*.py']]);
    for (const from of lines('triage/Dockerfile').filter((line) => line.startsWith('FROM'))) expect(from).toMatch(/^FROM (base|\S+@sha256:[0-9a-f]{64})( |$)/);
  });

  it('gives the service for other agents no network and no settings', () => {
    const mcp = service('mcp');
    expect(mcp).toMatch(/^ {4}network_mode: none$/m);
    expect(mcp).not.toMatch(/env_file|environment|ports/);
  });

  it('has an example of the settings without a key', () => {
    expect(lines('env.example').filter((line) => /KEY|TOKEN|CHAT/.test(line))).toEqual(['OPENAI_API_KEY=', 'TELEGRAM_BOT_TOKEN=', 'TELEGRAM_CHAT_ID=', 'LANGSMITH_API_KEY=']);
  });
});
