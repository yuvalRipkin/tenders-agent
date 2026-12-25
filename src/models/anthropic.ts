import Anthropic, { type ClientOptions } from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { costUsd, readAnswer, type AskModel, type ModelChoice, type Tier } from './ask.ts';

export function askAnthropic(choices: Record<Tier, ModelChoice>, options: ClientOptions): AskModel {
  const client = new Anthropic(options);
  return async (question) => {
    const choice = choices[question.tier];
    const message = await client.messages.create({
      model: choice.model,
      system: question.instructions,
      messages: [{ role: 'user', content: question.input }],
      output_config: { effort: choice.effort, format: zodOutputFormat(question.schema) },
      max_tokens: question.maxOutputTokens,
    });
    const { usage } = message;
    const cost = costUsd(choice, {
      input: usage.input_tokens,
      cachedInput: usage.cache_read_input_tokens ?? 0,
      cacheWrite: usage.cache_creation_input_tokens ?? 0,
      output: usage.output_tokens,
    });
    // Any other reason, such as a refusal or the token limit, leaves an answer we cannot trust.
    if (message.stop_reason !== 'end_turn') {
      return { value: null, problem: `the answer stopped at ${message.stop_reason}`, costUsd: cost };
    }
    const text = message.content.findLast((block) => block.type === 'text')?.text ?? '';
    return readAnswer(text, question.schema, cost);
  };
}
