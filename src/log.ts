import { destination, pino, stdTimeFunctions, type DestinationStream, type Logger } from 'pino';

export type { Logger };

/** API keys, also the masked ones that a provider quotes back in an error. */
const KEY = /\bsk-[\w*.-]+/g;
const MAIL = /[^\s"'<>()[\]:,;]+@[^\s"'<>()[\]:,;]+/g;
/** Israeli phone numbers. Publication numbers do not start with 0. */
const PHONE = /(?<![\w.-])(?:\+?972[- ]?|0)\d{1,2}[- ]?\d{3}[- ]?\d{4}(?!\d)/g;

const clean = (text: string) =>
  text.replace(KEY, '[key]').replace(MAIL, '[mail]').replace(PHONE, '[phone]');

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

/**
 * The log of a run: one JSON object per line, on stderr, so that stdout holds only the result of a
 * command. Every line passes through `clean`. It cannot recognise a person's name, so never log a
 * page, a profile or a question to a model.
 */
export function createLogger(
  // Written at once, so that the last line is there also when the process is killed.
  stream: DestinationStream = destination({ dest: 2, sync: true }),
): Logger {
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
