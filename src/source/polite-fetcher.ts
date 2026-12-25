import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// From https://mr.gov.il/ilgstorefront/robots.txt, checked 2026-12-25. See DESIGN.md.
const MIN_GAP_MS = 10_000;
const OPENS_AT_UTC_MINUTE = 4 * 60;
const CLOSES_AT_UTC_MINUTE = 8 * 60 + 45;
const DISALLOWED = /^\/ilgstorefront\/[a-z]+\/(cart|checkout|my-account)(\/|$)/i;
const ALLOWED_HOST = 'mr.gov.il';

const USER_AGENT = 'tender-reader/0.1 (automated reader; follows robots.txt)';
const DOCUMENT = /^\/ilgstorefront\/[a-z]+\/p\/attachment\/[0-9A-F]+\//i;
const PAGE_TIMEOUT_MS = 60_000;
/** Files are larger than pages, and the timeout covers the whole download. */
const FILE_TIMEOUT_MS = 5 * 60_000;
export const MAX_FILE_BYTES = 50 * 1024 * 1024;
const LOCK_RETRY_MS = 1_000;
const SQLITE_BUSY = 5;

/** robots.txt does not allow a visit now. Try again when the window opens. */
export class OutsideVisitWindowError extends Error {
  override name = 'OutsideVisitWindowError';
}

/** The site refused us. The run must stop, and must not look for a way around it. */
export class SourceBlockedError extends Error {
  override name = 'SourceBlockedError';
}

/** The page is not the one we asked for: a challenge, an error page or a new layout. */
export class UnexpectedPageError extends Error {
  override name = 'UnexpectedPageError';
}

/** The site did not answer: a timeout or a broken connection. */
export class SourceUnreachableError extends Error {
  override name = 'SourceUnreachableError';
}

/** The file is too large, too slow or empty. Concerns this file only. */
export class FileNotTakenError extends Error {
  override name = 'FileNotTakenError';
}

/** True when asking for another page is pointless or not allowed. Other errors concern one page. */
export function isSourceFailure(error: unknown): error is Error {
  return (
    error instanceof OutsideVisitWindowError ||
    error instanceof SourceBlockedError ||
    error instanceof UnexpectedPageError ||
    error instanceof SourceUnreachableError
  );
}

export function isVisitAllowed(at: Date): boolean {
  const minute = at.getUTCHours() * 60 + at.getUTCMinutes();
  return minute >= OPENS_AT_UTC_MINUTE && minute < CLOSES_AT_UTC_MINUTE;
}

function msUntilClosing(at: Date): number {
  return Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate(), 0, CLOSES_AT_UTC_MINUTE) - at.getTime();
}

export interface PoliteFetcherOptions {
  /** Holds what was read and the time of the last request, so that the gap also holds between runs. */
  cacheDir: string;
  /** How long a saved result is reused. Shorter than a day, so a daily run reads fresh pages. */
  maxAgeMs?: number;
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * The only way this project requests a page from mr.gov.il. It keeps the limits of the
 * site's robots.txt in code: one request at a time, 10 seconds apart, inside the visiting
 * hours, and none after the site refuses once or serves a page we did not ask for.
 */
export class PoliteFetcher {
  /** Requests that reached the site, for run metrics. */
  requests = 0;

  readonly #cacheDir: string;
  readonly #maxAgeMs: number;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  readonly #sleep: (ms: number) => Promise<void>;
  #queue: Promise<unknown> = Promise.resolve();
  #stopped: Error | null = null;

  constructor(options: PoliteFetcherOptions) {
    this.#cacheDir = options.cacheDir;
    this.#maxAgeMs = options.maxAgeMs ?? 12 * 60 * 60 * 1000;
    this.#fetch = options.fetch ?? fetch;
    this.#now = options.now ?? Date.now;
    this.#sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  /**
   * Reads a page and parses it. Only the parsed result is saved, never the page, because
   * pages name contact people. So `parse` must return plain JSON data.
   *
   * `parse` throws `UnexpectedPageError` when the page may be a challenge page, which stops
   * the fetcher. Any other error concerns this page only. `fresh` skips the saved result.
   */
  get<T>(url: string, parse: (html: string) => T, { fresh = false } = {}): Promise<T> {
    const result = this.#queue.then(() => this.#getNow(url, parse, fresh));
    this.#queue = result.catch(() => undefined);
    return result;
  }

  /**
   * Downloads a document of a tender. Nothing is saved here: the caller keeps the file, so that
   * it is asked for once. A web page in place of a file may be a challenge, so it stops the
   * fetcher, like `UnexpectedPageError` in `get`.
   */
  download(url: string): Promise<Uint8Array> {
    const result = this.#queue.then(async () => {
      if (!DOCUMENT.test(checkedPath(url))) throw new Error(`Not a document of a tender: ${url}`);
      return this.#ask(url, FILE, ({ bytes, type }) => {
        if (bytes.length === 0) throw new FileNotTakenError(`The file is empty: ${url}`);
        if (looksLikePage(bytes, type)) throw new UnexpectedPageError(`A web page came in place of the file ${url}`);
        return bytes;
      });
    });
    this.#queue = result.catch(() => undefined);
    return result;
  }

  async #getNow<T>(url: string, parse: (html: string) => T, fresh: boolean): Promise<T> {
    checkedPath(url);

    const file = path.join(this.#cacheDir, 'pages', `${createHash('sha256').update(url).digest('hex')}.json`);
    const saved = fresh ? null : await readJson<{ fetchedAt: number; result: T }>(file);
    if (saved && this.#now() - saved.fetchedAt < this.#maxAgeMs) return saved.result;

    const result = await this.#ask(url, PAGE, parse);
    if (!fresh) await this.#write(file, { url, fetchedAt: this.#now(), result });
    return result;
  }

  /** Every request goes through here, so that nothing is sent after the site refused once. */
  async #ask<Body, T>(url: string, kind: Kind<Body>, parse: (body: Body) => T): Promise<T> {
    if (this.#stopped) {
      throw new SourceBlockedError('Not asking again: an earlier page was refused or unexpected', {
        cause: this.#stopped,
      });
    }
    const body = await this.#exclusively(() => this.#request(url, kind));
    try {
      return parse(body);
    } catch (error) {
      if (error instanceof UnexpectedPageError) this.#stopped = error;
      throw error;
    }
  }

  /**
   * Runs `work` while no other process that shares the folder does the same. SQLite holds the
   * lock, because the system releases it when a process crashes.
   */
  async #exclusively<T>(work: () => Promise<T>): Promise<T> {
    await mkdir(this.#cacheDir, { recursive: true });
    const lock = new DatabaseSync(path.join(this.#cacheDir, 'request-lock.db'));
    try {
      for (;;) {
        try {
          lock.exec('BEGIN EXCLUSIVE');
          break;
        } catch (error) {
          if ((error as { errcode?: number }).errcode !== SQLITE_BUSY) throw error;
          await this.#sleep(LOCK_RETRY_MS);
        }
      }
      return await work();
    } finally {
      lock.close();
    }
  }

  async #request<Body>(url: string, kind: Kind<Body>): Promise<Body> {
    const { accept, timeoutMs, read } = kind;
    const stateFile = path.join(this.#cacheDir, 'last-request.json');
    const last = await readJson<{ at: number }>(stateFile);
    const wait = last ? last.at + MIN_GAP_MS - this.#now() : 0;
    if (wait > 0) await this.#sleep(Math.min(wait, MIN_GAP_MS));

    // Check after the wait, because the window may have closed meanwhile.
    if (!isVisitAllowed(new Date(this.#now()))) {
      throw new OutsideVisitWindowError('mr.gov.il allows automated visits only from 04:00 to 08:45 UTC');
    }
    await this.#write(stateFile, { at: this.#now() });
    this.requests += 1;
    // An answer that is still on its way when the window closes is cut off.
    const untilClosing = msUntilClosing(new Date(this.#now()));
    const unreachable = (cause: unknown): never => {
      if (isTimeout(cause) && untilClosing < timeoutMs) throw new OutsideVisitWindowError('The visiting hours ended during an answer', { cause });
      if (cause instanceof FileNotTakenError) throw cause;
      throw new SourceUnreachableError(`mr.gov.il did not answer for ${url}`, { cause });
    };
    const response = await this.#fetch(url, {
      headers: { 'user-agent': USER_AGENT, accept },
      redirect: 'manual',
      signal: AbortSignal.timeout(Math.min(timeoutMs, untilClosing)),
    }).catch(unreachable);
    if (response.status !== 200) {
      const target = response.headers.get('location');
      const answer = `mr.gov.il answered ${response.status}${target ? ` (to ${target})` : ''} for ${url}`;
      // A missing page is normal. Anything else may be a refusal, so stop asking.
      if (response.status === 404) throw new Error(answer);
      this.#stopped = new SourceBlockedError(answer);
      throw this.#stopped;
    }
    return read(response).catch((error: unknown) => {
      // It answered, so one slow file does not mean that the site is down.
      if ((kind as Kind<unknown>) === FILE && isTimeout(error) && untilClosing >= timeoutMs) throw new FileNotTakenError(`The file did not arrive in time: ${url}`, { cause: error });
      return unreachable(error);
    });
  }

  async #write(file: string, value: unknown): Promise<void> {
    await mkdir(path.dirname(file), { recursive: true });
    // Rename is atomic, so a crash cannot leave half a file.
    await writeFile(`${file}.tmp`, JSON.stringify(value));
    await rename(`${file}.tmp`, file);
  }
}

/** What we ask for, and how its answer is read. */
interface Kind<Body> {
  accept: string;
  timeoutMs: number;
  read: (response: Response) => Promise<Body>;
}
const PAGE: Kind<string> = { accept: 'text/html', timeoutMs: PAGE_TIMEOUT_MS, read: (response) => response.text() };
const FILE: Kind<FileBody> = { accept: '*/*', timeoutMs: FILE_TIMEOUT_MS, read: readFileBody };

interface FileBody {
  bytes: Uint8Array;
  /** As the site states it. */
  type: string;
}

/** Stops at the limit instead of trusting the size that the site states. */
async function readFileBody(response: Response): Promise<FileBody> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of response.body ?? []) {
    size += part.length;
    if (size > MAX_FILE_BYTES) throw new FileNotTakenError(`The file is larger than ${MAX_FILE_BYTES} bytes`);
    parts.push(part);
  }
  return { bytes: Buffer.concat(parts), type: response.headers.get('content-type') ?? '' };
}

/** First by content, because the site may state any type for a file. PDF, ZIP, RTF and old Office files are never a page. */
function looksLikePage(bytes: Uint8Array, type: string): boolean {
  const start = new TextDecoder('latin1').decode(bytes.subarray(0, 1024));
  if (start.startsWith('PK') || start.startsWith('{\\rtf') || start.startsWith('\xd0\xcf\x11\xe0') || start.includes('%PDF-')) return false;
  return /html|json/i.test(type) || /^(?:\xef\xbb\xbf)?\s*(?:<[a-z!?]|\{)/i.test(start);
}

const isTimeout = (error: unknown) => error instanceof Error && error.name === 'TimeoutError';

/** The path of an address that we may ask for. */
function checkedPath(url: string): string {
  const { protocol, host, pathname } = new URL(url);
  if (protocol !== 'https:' || host !== ALLOWED_HOST) throw new Error(`Not a page on ${ALLOWED_HOST}: ${url}`);
  if (DISALLOWED.test(pathname)) throw new Error(`robots.txt disallows ${url}`);
  return pathname;
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}
