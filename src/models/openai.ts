import OpenAI, { type ClientOptions } from 'openai';
import { zodTextFormat } from 'openai/helpers/zod';
import { costUsd, highestCost, readAnswer, type AskModel, type ModelChoice, type Tier } from './ask.ts';

export function askOpenAI(choices: Record<Tier, ModelChoice>, options: ClientOptions): AskModel {
  const client = new OpenAI(options);
  return async (question) => {
    const choice = choices[question.tier];
    const response = await client.responses.create({
      model: choice.model,
      reasoning: { effort: choice.effort },
      instructions: question.instructions,
      input: question.input,
      text: { format: zodTextFormat(question.schema, question.name) },
      max_output_tokens: question.maxOutputTokens,
      // Do not keep the business profile on their side for later requests.
      store: false,
    });
    const { usage, status } = response;
    const why = response.incomplete_details?.reason ?? response.error?.message ?? 'no reason given';
    // A response that failed on their side may have no usage. It may be billed, so count the most
    // it can cost. One that finished always has usage.
    if (!usage) {
      if (status === 'completed') throw new Error('OpenAI reported no token usage, so the cost is unknown');
      return { value: null, problem: `the answer is ${status}: ${why}`, costUsd: highestCost(choice, question) };
    }
    const { cached_tokens: cachedInput = 0, cache_write_tokens: cacheWrite = 0 } =
      usage.input_tokens_details;
    const cost = costUsd(choice, {
      input: usage.input_tokens - cachedInput - cacheWrite,
      cachedInput,
      cacheWrite,
      output: usage.output_tokens,
    });
    if (status !== 'completed') {
      return { value: null, problem: `the answer is ${status}: ${why}`, costUsd: cost };
    }
    const refused = response.output
      .flatMap((item) => (item.type === 'message' ? item.content : []))
      .some((part) => part.type === 'refusal');
    if (refused) return { value: null, problem: 'the model refused', costUsd: cost };
    return readAnswer(response.output_text, question.schema, cost);
  };
}
