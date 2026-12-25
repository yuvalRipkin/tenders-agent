import { setTimeout as sleep } from 'node:timers/promises';
import { highestCost, mayBeBilled, retryNotTaken, type AskModel, type ModelChoice, type Tier } from './ask.ts';
import { askAnthropic } from './anthropic.ts';
import { askOpenAI } from './openai.ts';

interface Provider {
  keyVariable: string;
  /** Set here, because the clients would otherwise take an address from the environment. */
  baseURL: string;
  models: Record<Tier, ModelChoice>;
  ask: (models: Record<Tier, ModelChoice>, options: ProviderOptions) => AskModel;
}

interface ProviderOptions {
  apiKey: string;
  baseURL: string;
  timeout: number;
  maxRetries: number;
  fetch?: typeof fetch;
}

/**
 * Prices are for standard requests, checked on 2026-12-25. Both cheap models cost more for long
 * prompts (OpenAI above 272,000 tokens, Claude Haiku above 100,000), which ours never reach.
 *
 * https://developers.openai.com/api/docs/pricing
 * https://platform.claude.com/docs/en/about-claude/pricing
 */
const PROVIDERS = {
  openai: {
    keyVariable: 'OPENAI_API_KEY',
    baseURL: 'https://api.openai.com/v1',
    models: {
      cheap: {
        model: 'gpt-6-luna',
        effort: 'low',
        price: { input: 0.1, cachedInput: 0.01, cacheWrite: 0.125, output: 0.5 },
      },
      strong: {
        model: 'gpt-6.1-terra',
        effort: 'medium',
        price: { input: 1, cachedInput: 0.05, cacheWrite: 1.25, output: 5 },
      },
    },
    ask: askOpenAI,
  },
  anthropic: {
    keyVariable: 'ANTHROPIC_API_KEY',
    baseURL: 'https://api.anthropic.com',
    models: {
      cheap: {
        model: 'claude-haiku-5-5',
        effort: 'low',
        price: { input: 0.1, cachedInput: 0.01, cacheWrite: 0.125, output: 0.5 },
      },
      strong: {
        model: 'claude-sonnet-5-6',
        effort: 'medium',
        price: { input: 2, cachedInput: 0.1, cacheWrite: 2.5, output: 10 },
      },
    },
    ask: askAnthropic,
  },
} satisfies Record<string, Provider>;

/**
 * The most that the output of one answer may cost, on any model. The budget is checked between
 * steps, so this is about how far the last step can pass it. The input adds up to about $0.01.
 */
export const MAX_OUTPUT_COST_USD = 0.04;

/**
 * Called before each request with the most it can cost, and with 0 when it is sure that a failed
 * one cost nothing. Save it, so that a request whose answer was lost still counts. When it throws,
 * the request is not sent.
 */
export type OnRequest = (highestCostUsd: number) => void;

/**
 * Lowers the output limit of a question where the price of the model makes it too expensive, and
 * says before each request what it can cost.
 */
function limitCost(ask: AskModel, models: Record<Tier, ModelChoice>, onRequest: OnRequest): AskModel {
  return async (question) => {
    const choice = models[question.tier];
    const affordable = Math.floor((MAX_OUTPUT_COST_USD / choice.price.output) * 1_000_000);
    const limited = { ...question, maxOutputTokens: Math.min(question.maxOutputTokens, affordable) };
    onRequest(highestCost(choice, limited));
    try {
      return await ask(limited);
    } catch (error) {
      if (!mayBeBilled(error)) onRequest(0);
      throw error;
    }
  };
}

/** `MODEL_PROVIDER` chooses the provider: `openai` when it is not set, or `anthropic`. */
export function modelFromEnvironment(
  env: Record<string, string | undefined> = process.env,
  fetchFn?: typeof fetch,
  sleepFn: (ms: number) => Promise<unknown> = sleep,
  onRequest: OnRequest = () => {},
  timeoutMs = 10 * 60_000,
): AskModel {
  const name = env['MODEL_PROVIDER'] || 'openai';
  if (!Object.hasOwn(PROVIDERS, name)) {
    throw new Error(`MODEL_PROVIDER must be ${Object.keys(PROVIDERS).join(' or ')}, not ${name}`);
  }
  const provider: Provider = PROVIDERS[name as keyof typeof PROVIDERS];
  const apiKey = env[provider.keyVariable];
  if (!apiKey) throw new Error(`Set ${provider.keyVariable} to use ${name}`);
  const ask = provider.ask(provider.models, {
    apiKey,
    baseURL: provider.baseURL,
    // The clients would send any failed request again, also one that was billed. See `retryNotTaken`.
    maxRetries: 0,
    timeout: timeoutMs,
    ...(fetchFn ? { fetch: fetchFn } : {}),
  });
  return retryNotTaken(limitCost(ask, provider.models, onRequest), sleepFn);
}

/** For a conversation: someone waits for the answer, so it gives up after a minute. */
export function connectChatModel(onRequest: OnRequest): AskModel {
  return modelFromEnvironment(process.env, undefined, sleep, onRequest, 60_000);
}
