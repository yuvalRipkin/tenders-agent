// These tests fail CI when the image could carry a key or skip the install rules in SECURITY.md.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const lines = (file: string) =>
  readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() && !line.startsWith('#'));

describe('Docker image', () => {
  it('takes in only listed files', () => {
    const [first, ...allowed] = lines('.dockerignore');
    expect(first).toBe('*');
    expect(allowed).toEqual(['!package.json', '!pnpm-lock.yaml', '!pnpm-workspace.yaml', '!src', '!profiles']);
  });

  it('installs from the lockfile, with the pnpm settings, on a pinned base', () => {
    const text = lines('Dockerfile').join('\n');
    expect(text.match(/\bp?npm (install|i|ci|add)\b.*/g)).toEqual(['pnpm install --frozen-lockfile --prod']);
    expect(text).toMatch(/COPY .*pnpm-lock\.yaml.*pnpm-workspace\.yaml/);
    expect(text).toMatch(/^FROM node:22-slim@sha256:[0-9a-f]{64} AS base$/m);
  });

  it.each(['Dockerfile', 'compose.yaml'])('%s sets no key', (file) => {
    expect(lines(file).join('\n')).not.toMatch(/API_KEY|TELEGRAM/);
  });

  it('gives the service for other agents no network and no settings', () => {
    const service = lines('compose.yaml').join('\n').split(/^ {2}mcp:$/m)[1]?.split(/^\S/m)[0];
    expect(service).toMatch(/^ {4}network_mode: none$/m);
    expect(service).not.toMatch(/env_file|environment|ports/);
  });

  it('has an example of the settings without a key', () => {
    expect(lines('env.example').filter((line) => /KEY|TOKEN|CHAT/.test(line))).toEqual(['OPENAI_API_KEY=', 'TELEGRAM_BOT_TOKEN=', 'TELEGRAM_CHAT_ID=']);
  });
});
