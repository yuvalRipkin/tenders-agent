import type { Update } from '../../src/telegram/bot.ts';

export interface Sent {
  method: string;
  chat_id?: number;
  text?: string;
  reply_markup?: { inline_keyboard: { text: string; callback_data: string }[][] };
  [field: string]: unknown;
}

/** Answers like the Bot API, and keeps what it was asked. It has no network. */
export class FakeTelegram {
  static readonly token = '1:fake';
  readonly calls: Sent[] = [];
  /** Requests that Telegram refuses, or that get no answer, in order. Null lets one pass. */
  readonly failures: (Response | Error | null)[] = [];
  #updates: Update[] = [];
  #lastId = 100;
  /** The time in seconds that it gives to messages. */
  now = Date.parse('2026-12-26T05:00:00Z') / 1000;

  readonly fetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const method = /^https:\/\/api\.telegram\.org\/bot1:fake\/(\w+)$/.exec(input as string)?.[1];
    if (!method) return Promise.reject(new Error('Not the Bot API'));
    const body = JSON.parse(init?.body as string) as Record<string, unknown>;
    if (method === 'getUpdates') {
      // A higher offset forgets the updates before it.
      this.#updates = this.#updates.filter((u) => u.update_id >= (body['offset'] as number));
      return this.#answer(this.#updates);
    }
    const failure = this.failures.shift();
    if (failure instanceof Error) return Promise.reject(failure);
    if (failure) return Promise.resolve(failure);
    this.calls.push({ method, ...body });
    return this.#answer(method === 'sendMessage' ? { message_id: 7, date: this.now } : true);
  };

  static refusal(code: number, retryAfter?: number): Response {
    const parameters = retryAfter ? { retry_after: retryAfter } : undefined;
    return Response.json({ ok: false, error_code: code, description: 'refused', parameters }, { status: code });
  }

  /** The messages that reached the chat. */
  get texts(): string[] {
    return this.calls.filter((c) => c.method === 'sendMessage').map((c) => c.text ?? '');
  }

  press(data: string, chatId: number): Update {
    this.#lastId += 1;
    const update = { update_id: this.#lastId, callback_query: { id: `q${this.#lastId}`, data, message: { message_id: 7, chat: { id: chatId } } } };
    this.#updates.push(update);
    return update;
  }

  /** A message that the person wrote. */
  write(text: string, chatId: number, more: Partial<NonNullable<Update['message']>> = {}): Update {
    this.#lastId += 1;
    const message = {
      message_id: this.#lastId, date: this.now,
      from: { id: chatId, is_bot: false }, chat: { id: chatId, type: 'private' }, text, ...more,
    };
    const update = { update_id: this.#lastId, message };
    this.#updates.push(update);
    return update;
  }

  #answer(result: unknown): Promise<Response> {
    return Promise.resolve(Response.json({ ok: true, result }));
  }
}
