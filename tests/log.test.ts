import { spawnSync } from 'node:child_process';
import { APIError } from 'openai';
import { describe, expect, it } from 'vitest';
import { createLogger, quote, type Logger } from '../src/log.ts';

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

  it('removes the token of a Telegram bot', () => {
    const token = `123456789:${'Ab-_'.repeat(9)}`;
    expect(logOf((log) => log.warn({ problem: `bot${token}/getMe` }))).not.toContain('Ab-_');
  });

  it.each([
    '(02) 6543210', '02.6543210', '052 - 1234567', '0521234567', '972-(0)52-1234567', '+972-52-123-4567', '1-800-123-456',
  ])('removes the phone number %s', (phone) => {
    expect(JSON.parse(logOf((log) => log.info({ problem: `טל. ${phone}, דנה` })))).toMatchObject({ problem: expect.stringMatching(/^טל\. \(?\[phone\], דנה$/) as string });
  });

  it('leaves out text that a model or a page wrote', () => {
    const problem = `invalid answer ${quote('דנה «כהן»')}: bad score`;
    expect(JSON.parse(logOf((log) => log.warn({ problem })))).toMatchObject({ problem: 'invalid answer «…»: bad score' });
  });

  it('keeps the path of a dependency in a stack', () => {
    const at = 'at f (file:///app/node_modules/.pnpm/@langchain+langgraph@1.8.1_zod@4.6.7/node_modules/a/dist/graph.js:309:9)';
    expect(JSON.parse(logOf((log) => log.info({ at })))).toMatchObject({ at });
  });

  it('is quick with a very long word', () => {
    const startedAt = performance.now();
    logOf((log) => log.info({ problem: 'a'.repeat(200_000) }));
    expect(performance.now() - startedAt).toBeLessThan(1_000);
  });

  it.runIf(process.platform === 'linux')('does not stop the program when it cannot be written', () => {
    const script = `import { createLogger } from './src/log.ts';
      const log = createLogger(); log.info('a'); log.info('b'); console.log('went on');`;
    const { stdout, status } = spawnSync('sh', ['-c', 'exec "$0" --input-type=module -e "$1" 2>/dev/full', process.execPath, script], { encoding: 'utf8' });
    expect({ stdout, status }).toEqual({ stdout: 'went on\n', status: 0 });
  });

  it('keeps the values that identify a run and a tender', () => {
    const values = {
      runId: '05234567-0521-4234-8567-052123456789',
      problem: 'https://mr.gov.il/ilgstorefront/he/p/4000627054 25/12/2026 10:00, 07.01.2027 09:30',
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
