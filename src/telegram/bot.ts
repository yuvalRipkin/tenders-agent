// The only code that sends anything to a person. It talks to one private chat, the one in
// TELEGRAM_CHAT_ID. The API is plain HTTPS and JSON, so it needs no library.
// https://core.telegram.org/bots/api, checked 2026-12-25.

export interface TelegramSettings {
  token: string;
  chatId: number;
}

/** Null when Telegram is not set up. Never puts the token in an error. */
export function telegramFromEnvironment(env: Record<string, string | undefined> = process.env): TelegramSettings | null {
  const token = env['TELEGRAM_BOT_TOKEN'];
  const chat = env['TELEGRAM_CHAT_ID'];
  if (!token && !chat) return null;
  if (!token || !chat) throw new Error('Set both TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID, or neither. See DEPLOY.md');
  // The id of a group is negative. Everyone in a group could read a report and approve it.
  if (!/^[1-9]\d*$/.test(chat)) throw new Error('TELEGRAM_CHAT_ID must be the number of a private chat. See DEPLOY.md');
  return { token: checkToken(token), chatId: Number(chat) };
}

export function checkToken(token: string): string {
  if (!/^\d+:[\w-]+$/.test(token)) throw new Error('TELEGRAM_BOT_TOKEN does not look like a bot token. See DEPLOY.md');
  return token;
}

/** Telegram refused a request or did not answer. */
export class TelegramError extends Error {
  override name = 'TelegramError';
  /** How long Telegram asked to wait, if it did. */
  readonly retryAfterMs: number | null;
  /** The answer of Telegram, or null when none came. 400 means that it will never take this message. */
  readonly code: number | null;

  constructor(message: string, retryAfterMs: number | null = null, code: number | null = null) {
    super(message);
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}

export interface Button {
  text: string;
  /** Comes back when it is pressed. At most 64 bytes. */
  data: string;
}

/** The parts of an update that we read. */
export interface Update {
  update_id: number;
  callback_query?: { id: string; data?: string; message?: { message_id: number; chat: { id: number } } };
  message?: {
    message_id: number;
    /** In seconds. */
    date: number;
    from?: { id: number; is_bot: boolean };
    chat: { id: number; type: string; first_name?: string };
    text?: string;
    /** Set when someone else wrote it. */
    forward_origin?: object;
  };
}

interface Reply {
  ok: boolean;
  result?: unknown;
  description?: string;
  error_code?: number;
  parameters?: { retry_after?: number };
}

const TIMEOUT_MS = 30_000;
/** Telegram asks for at most one message a second in a chat. */
export const BETWEEN_MESSAGES_MS = 1_100;

/** One method of the Bot API. The token is part of the address, so no error may name the address. */
async function call(token: string, fetcher: typeof fetch, method: string, body: object, timeoutMs = TIMEOUT_MS, stop?: AbortSignal): Promise<unknown> {
  let reply: Reply;
  try {
    const response = await fetcher(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(stop ? [stop] : [])]),
    });
    reply = (await response.json()) as Reply;
  } catch (error) {
    const { name, cause } = error as { name?: string; cause?: { code?: string } };
    // Not kept as the cause: the original could name the address, which holds the token.
    throw new TelegramError(`${method}: no usable answer (${cause?.code ?? name ?? 'unknown'})`);
  }
  if (!reply.ok) {
    const wait = reply.parameters?.retry_after;
    throw new TelegramError(`${method}: ${reply.error_code} ${reply.description}`, wait ? wait * 1000 : null, reply.error_code ?? null);
  }
  return reply.result;
}

export type UpdateType = 'callback_query' | 'message';

/** Waits up to `waitSeconds` for updates of these types. Asking with a higher offset forgets the earlier ones. */
export async function getUpdates(
  token: string, offset: number, types: readonly UpdateType[], waitSeconds: number, fetcher: typeof fetch = fetch, stop?: AbortSignal,
): Promise<Update[]> {
  const body = { offset, timeout: waitSeconds, allowed_updates: types };
  return (await call(token, fetcher, 'getUpdates', body, waitSeconds * 1000 + TIMEOUT_MS, stop)) as Update[];
}

export class TelegramBot {
  readonly #token: string;
  readonly #fetch: typeof fetch;
  #beforeSend: () => void = () => undefined;
  readonly chatId: number;
  /** The number of the bot. It is public, unlike the rest of the token. */
  readonly id: string;

  constructor({ token, chatId }: TelegramSettings, fetcher: typeof fetch = fetch) {
    this.#token = token;
    this.id = token.split(':')[0] ?? '';
    this.chatId = chatId;
    this.#fetch = fetcher;
  }

  /** Calls `listener` before each new message, whichever part of the program sends it. */
  onSend(listener: () => void): void {
    this.#beforeSend = listener;
  }

  /** `html` is at most 4,096 characters without its tags. Gives the time of the message by Telegram's clock, in whole seconds. */
  async send(html: string, buttons: readonly Button[] = []): Promise<Date> {
    this.#beforeSend();
    const message = await this.#call('sendMessage', {
      ...this.#text(html),
      ...(buttons.length === 0
        ? {}
        : { reply_markup: { inline_keyboard: [buttons.map((b) => ({ text: b.text, callback_data: b.data }))] } }),
    });
    return new Date((message as { date: number }).date * 1000);
  }

  /** Replaces a message, and removes its buttons. */
  async edit(messageId: number, html: string): Promise<void> {
    await this.#call('editMessageText', { ...this.#text(html), message_id: messageId });
  }

  /** Tells the app that a press was received. */
  async answerPress(id: string, text: string): Promise<void> {
    await this.#call('answerCallbackQuery', { callback_query_id: id, text });
  }

  /** Shows "typing" for a few seconds, while an answer is made. */
  async typing(): Promise<void> {
    await this.#call('sendChatAction', { chat_id: this.chatId, action: 'typing' });
  }

  updates(offset: number, types: readonly UpdateType[], waitSeconds: number, stop?: AbortSignal): Promise<Update[]> {
    return getUpdates(this.#token, offset, types, waitSeconds, this.#fetch, stop);
  }

  #text(html: string) {
    return { chat_id: this.chatId, text: html, parse_mode: 'HTML', link_preview_options: { is_disabled: true } };
  }

  #call(method: string, body: object): Promise<unknown> {
    return call(this.#token, this.#fetch, method, body);
  }
}
