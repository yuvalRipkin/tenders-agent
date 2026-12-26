import { destination, pino, stdTimeFunctions, type DestinationStream, type Logger } from 'pino';

export type { Logger };

/** API keys, also the masked ones that a provider quotes back in an error. */
const KEY = /\b(?:sk-|lsv2_)[\w*.-]+/g;
/** The token of a Telegram bot. */
const BOT_TOKEN = /\d{6,}:[\w-]{30,}/g;
/** Lengths are limited so that a long string stays quick. A package path (`zod@4.6.7`) is no address. */
const MAIL = /[\w.%+-]{1,64}@(?:[a-z\d-]{1,63}\.){1,8}[a-z]{2,24}/gi;
/** Israeli phone numbers. Publication numbers do not start with 0. */
const PHONE =
  /(?<!\w)(?:(?:\+?972[-. ()]{0,3}0?|0)[-. ()]{0,3}\d{1,2}[-. ()]{0,3}\d{3}[-. ]{0,3}\d{4}|1[-. ]{0,3}[78]00[-. ]{0,3}\d{3}[-. ]{0,3}\d{3})(?!\d)/g;
const QUOTE = /«[^«»]*»/g;

/**
 * Marks text that a model or a page wrote, inside a problem or an error message. It can name a
 * person, so the log leaves it out. The saved state of the run keeps it.
 */
export const quote = (text: string) => `«${text.replace(/[«»]/g, '"')}»`;

/** For a publication number that a model wrote: it can put any text there. */
export const quoteNumber = (text: string) => (/^\d+$/.test(text) ? text : quote(text));

/** Removes keys, contact details and quoted text of a model or a page. */
export const clean = (text: string) =>
  text.replace(QUOTE, '«…»').replace(KEY, '[key]').replace(BOT_TOKEN, '[key]').replace(MAIL, '[mail]').replace(PHONE, '[phone]');

/**
 * Picks the fields of an error by name. The errors of the model clients also hold the headers and
 * the body of the answer, which do not belong in a log.
 */
function describe(error: unknown): unknown {
  if (!(error instanceof Error)) return String(error);
  const { status, code } = error as { status?: unknown; code?: unknown };
  return {
    type: error.name,
    message: error.message,
    status,
    code,
    stack: error.stack,
    ...(error.cause === undefined ? {} : { cause: describe(error.cause) }),
  };
}

/** One line about an error, to save with what failed. */
export const errorText = (error: unknown) => (error instanceof Error ? `${error.name}: ${error.message}` : String(error));

function stderr(): DestinationStream {
  // Written at once, so that the last line is there also when the process is killed.
  const stream = destination({ dest: 2, sync: true });
  // Without a listener, a full disk would stop the run and lose an answer that was paid for.
  stream.on('error', () => {});
  return stream;
}

/**
 * The log of a run: one JSON object per line, on stderr, so that stdout holds only the result of a
 * command. Every line passes through `clean`. It cannot recognise a person's name, so never log a
 * page, a profile or a question to a model.
 */
export function createLogger(stream: DestinationStream = stderr()): Logger {
  return pino(
    {
      base: null,
      timestamp: stdTimeFunctions.isoTime,
      formatters: { level: (level) => ({ level }) },
      serializers: { err: describe },
      hooks: {
        // Cleans the values and not the text of the line, which would break its JSON escapes.
        streamWrite: (line) => {
          const value: unknown = JSON.parse(line, (_, v: unknown) => (typeof v === 'string' ? clean(v) : v));
          return `${JSON.stringify(value)}\n`;
        },
      },
    },
    stream,
  );
}
