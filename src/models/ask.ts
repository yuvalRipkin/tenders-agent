import type { z } from 'zod';

/** `strong` is for the few questions that decide the most, `cheap` for the ones asked in bulk. */
export type Tier = 'cheap' | 'strong';

export interface Question<T> {
  tier: Tier;
  /** Our instructions. Never put text from a tender page here. */
  instructions: string;
  /** What the question is about. May hold text that others wrote. */
  input: string;
  /** Names the answer format. Letters and underscores. */
  name: string;
  /** Use plain types only: providers reject or ignore rules such as a minimum. */
  schema: z.ZodType<T>;
  /** Limits the cost of one answer. Includes the tokens the model spends on reasoning. */
  maxOutputTokens: number;
}

/** What was paid is known also when there is no usable answer. */
export interface Answer<T> {
  value: T | null;
  costUsd: number;
  /** Set when `value` is null. */
  problem?: string;
}

/** Asks one model of one provider. Throws when the request itself fails, such as on a wrong key. */
export type AskModel = <T>(question: Question<T>) => Promise<Answer<T>>;

export interface ModelChoice {
  model: string;
  effort: 'low' | 'medium' | 'high';
  /** US dollars for a million tokens. */
  price: { input: number; cachedInput: number; cacheWrite: number; output: number };
}

export interface TokenUse {
  /** Input tokens that were neither read from the cache nor written to it. */
  input: number;
  cachedInput: number;
  cacheWrite: number;
  /** Includes reasoning. */
  output: number;
}

export function costUsd({ price }: ModelChoice, used: TokenUse): number {
  return (
    (used.input * price.input +
      used.cachedInput * price.cachedInput +
      used.cacheWrite * price.cacheWrite +
      used.output * price.output) /
    1_000_000
  );
}

/** Reads the JSON text of an answer that the provider reported as finished. */
export function readAnswer<T>(text: string, schema: z.ZodType<T>, cost: number): Answer<T> {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { value: null, problem: 'the answer is not JSON', costUsd: cost };
  }
  const checked = schema.safeParse(json);
  if (checked.success) return { value: checked.data, costUsd: cost };
  return { value: null, problem: `the answer has the wrong shape: ${checked.error.message}`, costUsd: cost };
}

/** A request that failed, and the most it can have cost: the provider may bill it all the same. */
export class ModelRequestError extends Error {
  override name = 'ModelRequestError';
  readonly maxCostUsd: number;
  readonly status: number | undefined;
  readonly code: string | null | undefined;

  constructor(cause: unknown, highestCostUsd: number) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    const { status, code } = cause as { status?: number; code?: string | null };
    this.status = status;
    this.code = code;
    // A request that was refused as wrong, or not taken, is not billed. 408 is a timeout.
    const refused = status !== undefined && ((status >= 400 && status < 500 && status !== 408) || NOT_TAKEN.has(status));
    this.maxCostUsd = refused ? 0 : highestCostUsd;
  }
}

/**
 * The most that one question can cost. A token is never shorter than a byte, so the bytes of the
 * input are a safe limit. The answer format adds a little, which 2,000 tokens cover.
 */
export function highestCost(
  { price }: ModelChoice,
  { instructions, input, maxOutputTokens }: Pick<Question<unknown>, 'instructions' | 'input' | 'maxOutputTokens'>,
): number {
  const inputTokens = Buffer.byteLength(instructions) + Buffer.byteLength(input) + 2_000;
  return (inputTokens * Math.max(price.input, price.cacheWrite) + maxOutputTokens * price.output) / 1_000_000;
}

/** Refusals to take a request at all: too many requests (429), or overloaded (529, from Claude). */
const NOT_TAKEN = new Set([429, 529]);
const WAITS_MS = [5_000, 20_000, 60_000];

/**
 * Asks again only after the provider refused to take the question, which costs nothing. After any
 * other failure, such as a timeout, the first attempt may be billed, so asking again would spend
 * money that the budget does not count.
 */
export function retryNotTaken(ask: AskModel, sleep: (ms: number) => Promise<unknown>): AskModel {
  return async (question) => {
    for (const wait of WAITS_MS) {
      try {
        return await ask(question);
      } catch (error) {
        const { status, code } = error as { status?: number; code?: string | null };
        // Waiting does not bring more credit.
        if (status === undefined || !NOT_TAKEN.has(status) || code === 'insufficient_quota') throw error;
        await sleep(wait);
      }
    }
    return ask(question);
  };
}
