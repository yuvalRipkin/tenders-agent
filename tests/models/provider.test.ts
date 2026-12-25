import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { Question } from '../../src/models/ask.ts';
import { modelFromEnvironment } from '../../src/models/provider.ts';

const question: Question<{ answer: string }> = {
  tier: 'cheap',
  instructions: 'our rules',
  input: 'their text',
  name: 'reply',
  schema: z.object({ answer: z.string() }),
  maxOutputTokens: 500,
};

interface Sent {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
}

/** The real client of the provider, over a fake network that always sends `response`. */
function connect(env: Record<string, string>, response: unknown) {
  const sent: Sent[] = [];
  const ask = modelFromEnvironment(env, (url, init) => {
    sent.push({
      url: url instanceof Request ? url.url : String(url),
      headers: new Headers(init?.headers),
      body: JSON.parse(init?.body as string) as Record<string, unknown>,
    });
    return Promise.resolve(Response.json(response));
  });
  return { ask, sent };
}

// 1,000 input tokens of which 400 were cached and 200 written to the cache, and 2,000 output tokens.
const openai = (text: string, more: object = {}) => ({
  id: 'r1',
  object: 'response',
  status: 'completed',
  output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] }],
  usage: {
    input_tokens: 1000,
    input_tokens_details: { cached_tokens: 400, cache_write_tokens: 200 },
    output_tokens: 2000,
    output_tokens_details: { reasoning_tokens: 1500 },
    total_tokens: 3000,
  },
  ...more,
});
const anthropic = (text: string, more: object = {}) => ({
  id: 'm1',
  type: 'message',
  role: 'assistant',
  content: [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text }],
  stop_reason: 'end_turn',
  usage: { input_tokens: 400, cache_read_input_tokens: 400, cache_creation_input_tokens: 200, output_tokens: 2000 },
  ...more,
});

const good = JSON.stringify({ answer: 'yes' });
const cheapCost = (400 * 0.1 + 400 * 0.01 + 200 * 0.125 + 2000 * 0.5) / 1e6;

describe('MODEL_PROVIDER', () => {
  it('uses OpenAI when it is not set', async () => {
    const { ask, sent } = connect({ OPENAI_API_KEY: 'k' }, openai(good));
    const answer = await ask(question);
    expect(answer.value).toEqual({ answer: 'yes' });
    expect(answer.costUsd).toBeCloseTo(cheapCost, 10);
    await ask({ ...question, tier: 'strong' });

    expect(sent[0]?.url).toBe('https://api.openai.com/v1/responses');
    expect(sent[0]?.headers.get('authorization')).toBe('Bearer k');
    expect(sent.map((s) => s.body['model'])).toEqual(['gpt-6-luna', 'gpt-6.1-terra']);
    expect(sent[0]?.body).toMatchObject({
      instructions: 'our rules',
      input: 'their text',
      max_output_tokens: 500,
      store: false,
      text: { format: { type: 'json_schema', name: 'reply', strict: true, schema: { required: ['answer'], additionalProperties: false } } },
    });
  });

  it('changes everything to Claude with one setting', async () => {
    const env = { MODEL_PROVIDER: 'anthropic', OPENAI_API_KEY: 'k', ANTHROPIC_API_KEY: 'a' };
    const { ask, sent } = connect(env, anthropic(good));
    const answer = await ask(question);
    expect(answer.value).toEqual({ answer: 'yes' });
    expect(answer.costUsd).toBeCloseTo(cheapCost, 10);
    const strong = await ask({ ...question, tier: 'strong' });
    expect(strong.costUsd).toBeCloseTo((400 * 2 + 400 * 0.1 + 200 * 2.5 + 2000 * 10) / 1e6, 10);

    expect(sent[0]?.url).toBe('https://api.anthropic.com/v1/messages');
    expect(sent[0]?.headers.get('authorization')).toBe('Bearer a');
    expect(sent.map((s) => s.body['model'])).toEqual(['claude-haiku-5-5', 'claude-sonnet-5-6']);
    expect(sent[0]?.body).toMatchObject({
      system: 'our rules',
      messages: [{ role: 'user', content: 'their text' }],
      max_tokens: 500,
      output_config: { effort: 'low', format: { type: 'json_schema', schema: { required: ['answer'], additionalProperties: false } } },
    });
  });

  it.each([
    ['openai', 'max_output_tokens', 8_000],
    ['anthropic', 'max_tokens', 4_000],
  ])('limits what one answer of %s can cost, by the price of the model', async (name, field, strongest) => {
    const env = { MODEL_PROVIDER: name, OPENAI_API_KEY: 'k', ANTHROPIC_API_KEY: 'a' };
    const { ask, sent } = connect(env, name === 'openai' ? openai(good) : anthropic(good));
    await ask({ ...question, maxOutputTokens: 16_000 });
    await ask({ ...question, maxOutputTokens: 16_000, tier: 'strong' });
    expect(sent.map((s) => s.body[field])).toEqual([16_000, strongest]);
  });

  it.each([
    [{ OPENAI_API_KEY: '' }, 'Set OPENAI_API_KEY'],
    [{ MODEL_PROVIDER: 'anthropic', OPENAI_API_KEY: 'k' }, 'Set ANTHROPIC_API_KEY'],
    [{ MODEL_PROVIDER: 'toString', OPENAI_API_KEY: 'k' }, 'MODEL_PROVIDER must be openai or anthropic'],
  ])('says what is missing in %o', (env, message) => {
    expect(() => modelFromEnvironment(env)).toThrow(message);
  });
});

it('sends the key only to the provider, whatever address the environment holds', async () => {
  vi.stubEnv('OPENAI_BASE_URL', 'https://elsewhere.example');
  vi.stubEnv('ANTHROPIC_BASE_URL', 'https://elsewhere.example');
  const first = connect({ OPENAI_API_KEY: 'k' }, openai(good));
  const second = connect({ MODEL_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'a' }, anthropic(good));
  await first.ask(question);
  await second.ask(question);
  vi.unstubAllEnvs();
  expect([first, second].map((c) => new URL(c.sent[0]?.url ?? '').host)).toEqual(['api.openai.com', 'api.anthropic.com']);
});

it.each(['openai', 'anthropic'])('sends a failed request to %s once, because a lost attempt may be billed', async (name) => {
  const env = { MODEL_PROVIDER: name, OPENAI_API_KEY: 'k', ANTHROPIC_API_KEY: 'a' };
  for (const fail of [
    () => Promise.reject(new Error('connection lost')),
    () => Promise.resolve(Response.json({ error: { message: 'busy' } }, { status: 503 })),
  ]) {
    let requests = 0;
    const ask = modelFromEnvironment(env, () => {
      requests += 1;
      return fail();
    });
    await expect(ask(question)).rejects.toThrow();
    expect(requests).toBe(1);
  }
});

it.each([
  ['openai', 429],
  ['anthropic', 429],
  ['anthropic', 529],
])('asks %s again after a %i, because it did not take the request', async (name, status) => {
  const env = { MODEL_PROVIDER: name, OPENAI_API_KEY: 'k', ANTHROPIC_API_KEY: 'a' };
  const waits: number[] = [];
  const answers = [Response.json({ error: { message: 'busy' } }, { status }), Response.json(name === 'openai' ? openai(good) : anthropic(good))];
  const ask = modelFromEnvironment(env, () => Promise.resolve(answers.shift() ?? Response.error()), (ms) => {
    waits.push(ms);
    return Promise.resolve();
  });
  expect((await ask(question)).value).toEqual({ answer: 'yes' });
  expect(waits).toEqual([5_000]);
});

it.each([['insufficient_quota', 1], ['rate_limit_exceeded', 4]])('gives up on a lasting 429 (%s) after %i requests', async (code, expected) => {
  let requests = 0;
  const ask = modelFromEnvironment({ OPENAI_API_KEY: 'k' }, () => {
    requests += 1;
    return Promise.resolve(Response.json({ error: { message: 'no', code } }, { status: 429 }));
  }, () => Promise.resolve());
  await expect(ask(question)).rejects.toThrow('429');
  expect(requests).toBe(expected);
});

describe('what a request can cost, before it is sent', () => {
  const costs = async (respond: () => Promise<Response>) => {
    const reported: number[] = [];
    const ask = modelFromEnvironment({ OPENAI_API_KEY: 'k' }, respond, () => Promise.resolve(), (usd) => reported.push(usd));
    await ask(question).catch(() => undefined);
    return reported;
  };
  const refusal = (status: number) => () => Promise.resolve(Response.json({ error: { message: 'no' } }, { status }));
  const lost = (code?: string) => () => Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('x'), { code }) }));

  it('is at least what the answer costs, and close to it', async () => {
    const [highest, ...more] = await costs(() => Promise.resolve(Response.json(openai(good))));
    // At most 500 output tokens at $0.50 for a million, and a little input.
    expect(highest).toBeGreaterThan(0.00025);
    expect(highest).toBeLessThan(0.001);
    expect(more).toEqual([]);
  });

  it.each([['a 401', refusal(401)], ['a 400', refusal(400)], ['no connection', lost('ECONNREFUSED')], ['no address', lost('ENOTFOUND')]])(
    'is taken back after %s, which cost nothing', async (_, respond) => {
      expect((await costs(respond)).at(-1)).toBe(0);
    });

  it.each([['a 500', refusal(500)], ['a timeout', refusal(408)], ['a connection that broke', lost('ECONNRESET')]])(
    'stays after %s, which may be billed', async (_, respond) => {
      expect((await costs(respond)).at(-1)).toBeGreaterThan(0);
    });
});

it('says why OpenAI failed when it reports no usage, and counts the most it can have cost', async () => {
  const failed = openai('', { status: 'failed', output: [], usage: null, error: { code: 'server_error', message: 'try later' } });
  const answer = await connect({ OPENAI_API_KEY: 'k' }, failed).ask(question);
  expect(answer).toMatchObject({ value: null, problem: 'the answer is failed: try later' });
  // At most 500 output tokens at $0.50 for a million, and a little input.
  expect(answer.costUsd).toBeGreaterThan(0.00025);
  expect(answer.costUsd).toBeLessThan(0.001);
});

describe('an answer that was paid for but cannot be used', () => {
  const refusal = [{ type: 'message', role: 'assistant', content: [{ type: 'refusal', refusal: 'no' }] }];
  it.each([
    ['cut short', openai('{"answer": "y', { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }), 'max_output_tokens'],
    ['a refusal', openai('', { output: refusal }), 'refused'],
    ['not JSON', openai('yes'), 'not JSON'],
    ['another shape', openai('{"reply": 1}'), 'wrong shape'],
  ])('from OpenAI: %s', async (_, response, problem) => {
    const answer = await connect({ OPENAI_API_KEY: 'k' }, response).ask(question);
    expect(answer.value).toBeNull();
    expect(answer.problem).toContain(problem);
    expect(answer.costUsd).toBeCloseTo(cheapCost, 10);
  });

  it.each(['max_tokens', 'refusal', 'schema_enforcement_failed'])('from Claude: %s', async (stop_reason) => {
    const env = { MODEL_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'a' };
    const answer = await connect(env, anthropic(good, { stop_reason })).ask(question);
    expect(answer.value).toBeNull();
    expect(answer.problem).toContain(stop_reason);
    expect(answer.costUsd).toBeCloseTo(cheapCost, 10);
  });
});
