import http from 'node:http';
import https from 'node:https';
import { describe, expect, it } from 'vitest';

describe('network block in tests', () => {
  it('blocks fetch', async () => {
    const error: unknown = await fetch('https://api.anthropic.com/v1/messages').catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(TypeError);
    expect(String((error as TypeError).cause)).toContain('Network access is blocked in tests');
  });

  it('blocks node:http and node:https', () => {
    expect(() => http.get('http://127.0.0.1:9')).toThrow('Network access is blocked in tests');
    expect(() => https.get('https://mr.gov.il')).toThrow('Network access is blocked in tests');
  });
});
