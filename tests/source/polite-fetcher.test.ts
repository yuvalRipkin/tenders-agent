import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FileNotTakenError,
  isVisitAllowed,
  MAX_FILE_BYTES,
  OutsideVisitWindowError,
  PoliteFetcher,
  SourceBlockedError,
  SourceUnreachableError,
  UnexpectedPageError,
} from '../../src/source/polite-fetcher.ts';

const page = (n: number) => `https://mr.gov.il/ilgstorefront/he/p/${n}`;
const LOCK_RETRY_MS = 1_000;
const echo = (html: string) => html;

let cacheDir: string;
let clock: number;
let requestTimes: number[];

beforeEach(() => {
  cacheDir = mkdtempSync(path.join(tmpdir(), 'polite-fetcher-'));
  clock = Date.parse('2026-12-26T05:00:00Z');
  requestTimes = [];
});
afterEach(() => {
  rmSync(cacheDir, { recursive: true });
});

function create(
  respond: () => Response = () => new Response('page'),
  onSleep: () => void = () => undefined,
) {
  const fetchPage = vi.fn((...args: Parameters<typeof fetch>) => {
    void args;
    requestTimes.push(clock);
    return new Promise<Response>((resolve) => resolve(respond()));
  });
  const fetcher = new PoliteFetcher({
    cacheDir,
    fetch: fetchPage,
    now: () => clock,
    sleep: (ms) => {
      // Waiting for the lock takes no time here: many fast retries would run the clock ahead
      // while the holder of the lock is still working.
      if (ms !== LOCK_RETRY_MS) clock += ms;
      onSleep();
      return new Promise((resolve) => setImmediate(resolve));
    },
  });
  return { fetcher, fetchPage };
}

describe('isVisitAllowed', () => {
  it.each([
    ['2026-12-26T03:59:59Z', false],
    ['2026-12-26T04:00:00Z', true],
    ['2026-12-26T08:44:59Z', true],
    ['2026-12-26T08:45:00Z', false],
  ])('%s: %s', (time, allowed) => {
    expect(isVisitAllowed(new Date(time))).toBe(allowed);
  });
});

describe('PoliteFetcher', () => {
  it('sends one request at a time, 10 seconds apart, even when asked in parallel', async () => {
    const { fetcher } = create();
    const start = clock;
    await Promise.all([1, 2, 3].map((n) => fetcher.get(page(n), echo)));
    expect(requestTimes).toEqual([start, start + 10_000, start + 20_000]);
  });

  it('keeps the gap between runs', async () => {
    await create().fetcher.get(page(1), echo);
    clock += 4_000;
    await create().fetcher.get(page(2), echo);
    expect(requestTimes[1]! - requestTimes[0]!).toBe(10_000);
  });

  it('keeps the gap between fetchers that run at the same time', async () => {
    const fetchers = [create(), create(), create()];
    await Promise.all(fetchers.map(({ fetcher }, n) => fetcher.get(page(n), echo)));
    expect(requestTimes).toHaveLength(3);
    expect(requestTimes[1]! - requestTimes[0]!).toBeGreaterThanOrEqual(10_000);
    expect(requestTimes[2]! - requestTimes[1]!).toBeGreaterThanOrEqual(10_000);
  });

  it('waits while another process is asking the site', async () => {
    const other = new DatabaseSync(path.join(cacheDir, 'request-lock.db'));
    other.exec('BEGIN EXCLUSIVE');
    let waits = 0;
    const { fetcher } = create(undefined, () => {
      waits += 1;
      expect(requestTimes).toEqual([]);
      if (waits === 3) other.close();
    });
    await fetcher.get(page(1), echo);
    expect(waits).toBe(3);
    expect(requestTimes).toHaveLength(1);
  });

  it('sends nothing outside the visiting hours', async () => {
    clock = Date.parse('2026-12-26T11:00:00Z');
    const { fetcher, fetchPage } = create();
    await expect(fetcher.get(page(1), echo)).rejects.toThrow(OutsideVisitWindowError);
    expect(fetchPage).not.toHaveBeenCalled();
  });

  it('stops when the window closes during the wait', async () => {
    clock = Date.parse('2026-12-26T08:44:55Z');
    const { fetcher, fetchPage } = create();
    await fetcher.get(page(1), echo);
    await expect(fetcher.get(page(2), echo)).rejects.toThrow(OutsideVisitWindowError);
    expect(fetchPage).toHaveBeenCalledOnce();
  });

  it.each([302, 401, 403, 429, 503])('sends nothing more after a %i', async (status) => {
    const { fetcher, fetchPage } = create(() => new Response(null, { status }));
    await expect(fetcher.get(page(1), echo)).rejects.toThrow(SourceBlockedError);
    await expect(fetcher.get(page(2), echo)).rejects.toThrow(SourceBlockedError);
    expect(fetchPage).toHaveBeenCalledOnce();
  });

  it('sends nothing more after a page that is not what we asked for', async () => {
    const { fetcher, fetchPage } = create();
    const reject = () => {
      throw new UnexpectedPageError('challenge');
    };
    await expect(fetcher.get(page(1), reject)).rejects.toThrow('challenge');
    await expect(fetcher.get(page(1), echo)).rejects.toThrow(SourceBlockedError);
    expect(fetchPage).toHaveBeenCalledOnce();
  });

  it.each([
    ['a missing page', () => new Response(null, { status: 404 }), echo],
    ['a page it cannot read', () => new Response('x'), () => { throw new Error('bad field'); }],
  ])('goes on after %s', async (_, respond, parse) => {
    const { fetcher, fetchPage } = create(respond);
    await expect(fetcher.get(page(1), parse)).rejects.toThrow();
    await fetcher.get(page(2), echo).catch(() => undefined);
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it('reports a broken connection as a failure of the source', async () => {
    const { fetcher } = create(() => {
      throw new TypeError('fetch failed');
    });
    await expect(fetcher.get(page(1), echo)).rejects.toThrow(SourceUnreachableError);
  });

  it('does not follow a redirect', async () => {
    const { fetcher, fetchPage } = create(
      () => new Response(null, { status: 302, headers: { location: 'https://example.com/' } }),
    );
    await expect(fetcher.get(page(1), echo)).rejects.toThrow('answered 302 (to https://example.com/)');
    expect(fetchPage.mock.calls[0]?.[1]).toMatchObject({ redirect: 'manual' });
  });

  it('reuses a saved result, also outside the visiting hours, until it is too old', async () => {
    const first = create();
    await first.fetcher.get(page(1), echo);
    clock = Date.parse('2026-12-26T11:00:00Z');
    const second = create();
    expect(await second.fetcher.get(page(1), echo)).toBe('page');
    expect(second.fetcher.requests).toBe(0);
    clock = Date.parse('2026-12-27T05:00:00Z');
    await second.fetcher.get(page(1), echo);
    expect(second.fetcher.requests).toBe(1);
  });

  it('asks again when a fresh page is needed', async () => {
    const { fetcher } = create();
    await fetcher.get(page(1), echo, { fresh: true });
    await fetcher.get(page(1), echo, { fresh: true });
    expect(fetcher.requests).toBe(2);
  });

  it('saves the parsed result and not the page', async () => {
    const { fetcher } = create(() => new Response('contact person'));
    await fetcher.get(page(1), () => ({ title: 'tender' }));
    const files = readdirSync(cacheDir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => readFileSync(path.join(entry.parentPath, entry.name), 'utf8'));
    expect(files.join()).toContain('tender');
    expect(files.join()).not.toContain('contact person');
  });

  it.each([
    'https://example.com/',
    'http://mr.gov.il/ilgstorefront/he/p/1',
    'https://mr.gov.il/ilgstorefront/he/cart',
    'https://mr.gov.il/ilgstorefront/he/my-account/orders',
  ])('refuses %s', async (url) => {
    const { fetcher, fetchPage } = create();
    await expect(fetcher.get(url, echo)).rejects.toThrow();
    expect(fetchPage).not.toHaveBeenCalled();
  });
});

describe('download', () => {
  const document = (n: number) => `https://mr.gov.il/ilgstorefront/he/p/attachment/00${n}F/booklet`;
  const pdf = () => new Response('%PDF-1.7');

  it('returns the bytes of the file', async () => {
    const { fetcher, fetchPage } = create(pdf);
    expect(Buffer.from(await fetcher.download(document(1))).toString()).toBe('%PDF-1.7');
    expect(fetchPage.mock.calls[0]?.[1]).toMatchObject({ redirect: 'manual' });
  });

  it('shares the queue and the 10 seconds with pages', async () => {
    const { fetcher } = create(pdf);
    await Promise.all([fetcher.get(page(1), echo), fetcher.download(document(1)), fetcher.download(document(2))]);
    expect(requestTimes.map((time) => time - requestTimes[0]!)).toEqual([0, 10_000, 20_000]);
  });

  it('sends nothing outside the visiting hours', async () => {
    clock = Date.parse('2026-12-26T11:00:00Z');
    const { fetcher, fetchPage } = create(pdf);
    await expect(fetcher.download(document(1))).rejects.toThrow(OutsideVisitWindowError);
    expect(fetchPage).not.toHaveBeenCalled();
  });

  it.each([
    ['a web page', () => new Response('\n<!DOCTYPE html><html>challenge'), UnexpectedPageError],
    ['a page without a doctype', () => new Response('<meta http-equiv="refresh" content="1">'), UnexpectedPageError],
    ['an XHTML page', () => new Response('<?xml version="1.0"?><!DOCTYPE html>'), UnexpectedPageError],
    ['a page of plain words', () => new Response('Access denied', { headers: { 'content-type': 'text/html' } }), UnexpectedPageError],
    ['a refusal', () => new Response(null, { status: 403 }), SourceBlockedError],
  ])('sends nothing more after %s', async (_, respond, error) => {
    const { fetcher, fetchPage } = create(respond);
    await expect(fetcher.download(document(1))).rejects.toThrow(error);
    await expect(fetcher.get(page(1), echo)).rejects.toThrow(SourceBlockedError);
    expect(fetchPage).toHaveBeenCalledOnce();
  });

  it('gives up on a file that is too large, and goes on with the next', async () => {
    const answers = [new Response(new Uint8Array(MAX_FILE_BYTES + 1)), pdf()];
    const { fetcher } = create(() => answers.shift()!);
    await expect(fetcher.download(document(1))).rejects.toThrow(FileNotTakenError);
    await expect(fetcher.download(document(2))).resolves.toHaveLength(8);
  });

  const slow = () =>
    new Response(new ReadableStream({ pull: (stream) => stream.error(new DOMException('too slow', 'TimeoutError')) }));

  it('takes an RTF file, which starts like JSON', async () => {
    const { fetcher } = create(() => new Response('{\\rtf1 text}'));
    await expect(fetcher.download(document(1))).resolves.toHaveLength(12);
  });

  it.each([['empty', () => new Response('')], ['too slow', slow]])('gives up on a file that is %s, and goes on', async (_, bad) => {
    const answers = [bad(), pdf()];
    const { fetcher } = create(() => answers.shift()!);
    await expect(fetcher.download(document(1))).rejects.toThrow(FileNotTakenError);
    await expect(fetcher.download(document(2))).resolves.toHaveLength(8);
  });

  it('cuts off a file that is still on its way when the visiting hours end', async () => {
    clock = Date.parse('2026-12-26T08:44:50Z');
    const limit = vi.spyOn(AbortSignal, 'timeout');
    const { fetcher } = create(slow);
    await expect(fetcher.download(document(1))).rejects.toThrow(OutsideVisitWindowError);
    expect(limit).toHaveBeenCalledWith(10_000);
    limit.mockRestore();
  });

  it.each([page(1), 'https://example.com/ilgstorefront/he/p/attachment/00F/x', 'https://mr.gov.il/ilgstorefront/he/cart'])(
    'refuses %s',
    async (url) => {
      const { fetcher, fetchPage } = create(pdf);
      await expect(fetcher.download(url)).rejects.toThrow();
      expect(fetchPage).not.toHaveBeenCalled();
    },
  );
});
