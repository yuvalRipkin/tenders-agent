import type { ConversationDeps } from '../../src/chat/conversation.ts';
import { modelFromEnvironment } from '../../src/models/provider.ts';

export interface Asked {
  /** `plan`, `answer` or another name of an answer format. */
  name: string;
  input: Record<string, unknown>;
  text: string;
  instructions: string;
}

/** The real client and its cost checks, over a provider that is not there. */
export class FakeModel {
  readonly asked: Asked[] = [];
  /** What it answers next, in order. An error means that no answer came. */
  readonly answers: (object | Error)[] = [];
  /** The model of each question. */
  readonly models: string[] = [];
  outputTokens = 100;

  readonly connect: ConversationDeps['connect'] = (onRequest) =>
    modelFromEnvironment({ OPENAI_API_KEY: 'k' }, (_, init) => this.#answer(init), () => Promise.resolve(), onRequest);

  #answer(init?: RequestInit): Promise<Response> {
    const body = JSON.parse(init?.body as string) as { model: string; input: string; instructions: string; text: { format: { name: string } } };
    this.models.push(body.model);
    this.asked.push({
      name: body.text.format.name, input: JSON.parse(body.input) as Record<string, unknown>, text: body.input, instructions: body.instructions,
    });
    const answer = this.answers.shift();
    if (!answer) throw new Error('The test expected no question');
    if (answer instanceof Error) return Promise.reject(answer);
    return Promise.resolve(Response.json({
      id: 'r', object: 'response', status: 'completed',
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify(answer), annotations: [] }] }],
      usage: {
        input_tokens: 1000, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
        output_tokens: this.outputTokens, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 1000 + this.outputTokens,
      },
    }));
  }
}

/** A plan that asks for nothing, with the given parts. */
export const plan = (parts: object = {}) => ({
  other_subject: 'none', question: null, look_in: 'nothing', tender_numbers: [], business_type: null, tender_words: [], topic: 'general', run_triage: false, reminder: false, show_rest: false, closes_from: null, closes_until: null, opinions: [], new_profile: null, company_edits: null, show: 'nothing', undo: null, ask_back: null, ...parts,
});

/** Edits that change no fact of the company, with the given parts. */
export const edits = (parts: object = {}) => ({ founded_year: null, turnover: [], staff: [], certificates: [], projects: [], other: [], ...parts });
