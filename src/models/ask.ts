import type { z } from 'zod';

export interface ModelUse {
  model: string;
  inputTokens: number;
  /** Includes reasoning. */
  outputTokens: number;
  /** The part of the cost that the output tokens made. */
  outputCostUsd: number;
}

/** An answer and what it cost. */
export interface Paid<T> {
  value: T;
  costUsd: number;
  /** Which model answered, for the trace. */
  use?: ModelUse;
  /**
   * What the model was asked, for the trace: our instructions and the public facts of the tenders. It
   * leaves out what is private, which is the text of the profile and the opinions of the person.
   */
  asked?: { instructions: string; input: string };
  /** What was wrong with the answer, or why there is none. The run records it and goes on. */
  problem?: string;
}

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
export type Answer<T> = Paid<T | null>;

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

/** What an answer cost, and what for. */
export function payment({ model, price }: ModelChoice, used: TokenUse): Omit<Answer<never>, 'value'> {
  const inputCostUsd =
    (used.input * price.input + used.cachedInput * price.cachedInput + used.cacheWrite * price.cacheWrite) / 1_000_000;
  const outputCostUsd = (used.output * price.output) / 1_000_000;
  return {
    costUsd: inputCostUsd + outputCostUsd,
    use: { model, inputTokens: used.input + used.cachedInput + used.cacheWrite, outputTokens: used.output, outputCostUsd },
  };
}

/** Reads the JSON text of an answer that the provider reported as finished. */
export function readAnswer<T>(text: string, schema: z.ZodType<T>, paid: Omit<Answer<never>, 'value'>): Answer<T> {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { value: null, problem: 'the answer is not JSON', ...paid };
  }
  const checked = schema.safeParse(json);
  if (checked.success) return { value: checked.data, ...paid };
  return { value: null, problem: `the answer has the wrong shape: ${checked.error.message}`, ...paid };
}

const NOT_CONNECTED = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH']);

/** False only when it is sure that the provider did no work for a request that failed. */
export function mayBeBilled(error: unknown): boolean {
  const { status } = error as { status?: number };
  // Refused as wrong, or not taken. 408 is a timeout.
  if (status !== undefined) return !((status >= 400 && status < 500 && status !== 408) || NOT_TAKEN.has(status));
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if (NOT_CONNECTED.has((cause as { code?: string }).code ?? '')) return false;
  }
  return true;
}

/** The provider would not take the request as it is. The text of a tender can cause it, and so can a wrong setting. */
export const isRefused = (error: unknown) => (error as { status?: number }).status === 400;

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
