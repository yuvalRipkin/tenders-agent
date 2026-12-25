import { APIError } from 'openai';
import { describe, expect, it } from 'vitest';
import { createLogger, type Logger } from '../src/log.ts';

function logOf(write: (log: Logger) => void): string {
  let text = '';
  write(createLogger({ write: (line) => void (text += line) }));
  return text;
}

describe('the log', () => {
  it('removes keys, mail addresses and phone numbers, wherever they are', () => {
    const text = logOf((log) => {
      log.child({ step: 'sk-ant-api03-abc_DEF' }).warn(
        { problem: 'line\ndana@example.gov.il', list: ['טל: 052-1234567, 02-6543210', '+972 52 123 4567'] },
        'sk-proj-****abcd',
      );
    });
    expect(JSON.parse(text)).toMatchObject({
      step: '[key]',
      problem: 'line\n[mail]',
      list: ['טל: [phone], [phone]', '[phone]'],
      msg: '[key]',
    });
  });

  it('keeps the values that identify a run and a tender', () => {
    const values = {
      runId: '05234567-0521-4234-8567-052123456789',
      problem: 'https://mr.gov.il/ilgstorefront/he/p/4000627054 25/12/2026 10:00',
      costUsd: 0.0123456789,
    };
    expect(JSON.parse(logOf((log) => log.info(values)))).toMatchObject(values);
  });

  it('leaves out the headers and the body of a refused model request', () => {
    const body = { message: 'Incorrect API key provided: sk-proj-abc123.', code: 'invalid_api_key' };
    const err = APIError.generate(401, { error: body }, undefined, new Headers({ 'set-cookie': 'session=1' }));
    const line = JSON.parse(logOf((log) => log.error({ err }))) as { err: object };
    expect(Object.keys(line.err)).toEqual(['type', 'message', 'status', 'code', 'stack']);
    expect(line.err).toMatchObject({ status: 401, code: 'invalid_api_key', message: '401 Incorrect API key provided: [key]' });
  });

  it('says what caused an error', () => {
    const err = new Error('no answer', { cause: Object.assign(new Error('reset'), { code: 'ECONNRESET' }) });
    expect(JSON.parse(logOf((log) => log.error({ err })))).toMatchObject({ err: { cause: { message: 'reset', code: 'ECONNRESET' } } });
  });
});
