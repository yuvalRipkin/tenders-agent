import type { Talk } from '../chat/businesses.ts';
import type { Logger } from '../log.ts';
import { DELIVERED, GIVEN_UP, type Turn } from '../store/chat.ts';
import { TelegramError, BETWEEN_MESSAGES_MS, type TelegramBot, type Update } from './bot.ts';
import { toMessages } from './text.ts';

export interface TelegramChatDeps {
  bot: TelegramBot;
  conversation: Talk & { choose: (channel: string, profileId: string) => void };
  sleep: (ms: number) => Promise<unknown>;
  log: Logger;
}

/**
 * Carries the conversation over Telegram, and decides nothing itself. A person can answer a proposed
 * change in words. The buttons are only a shorter way.
 */
export class TelegramChat {
  readonly #deps: TelegramChatDeps;
  /** Every bot numbers the messages of a chat from the start, so a new bot is a new channel. */
  readonly #channel: string;

  constructor(deps: TelegramChatDeps) {
    this.#deps = deps;
    this.#channel = `telegram:${deps.bot.id}:${deps.bot.chatId}`;
    // Alerts, reports and reminders use the same chat, and a "yes" may be meant for one of those.
    deps.bot.onSend(() => { deps.conversation.willSend(this.#channel); });
  }

  /** Handles a message or a press on one of our buttons, and ignores any other update. */
  async receive({ message, callback_query: query }: Update): Promise<void> {
    if (message) await this.#message(message);
    else if (query) await this.#press(query);
  }

  /** The person approved a report about this business, so what they write next is about it. */
  choose(profileId: string): void {
    this.#deps.conversation.choose(this.#channel, profileId);
  }

  /** Sends what was answered and did not arrive yet. */
  async advance(): Promise<void> {
    const { conversation, log } = this.#deps;
    for (const turn of conversation.undelivered(this.#channel)) {
      try {
        await this.#send(turn);
      } catch (err) {
        // Telegram will never take it, so it must not come back every minute.
        const isRefused = err instanceof TelegramError && err.code === 400;
        if (isRefused) conversation.delivered(turn.id, GIVEN_UP);
        log.warn({ turn: turn.id, err }, isRefused ? 'Telegram refused an answer' : 'could not send an answer, trying again soon');
      }
    }
  }

  async #message({ chat, from, message_id: id, date, text, forward_origin: forwarded }: NonNullable<Update['message']>): Promise<void> {
    const { bot, conversation, log } = this.#deps;
    // Only the person whose private chat was set up. In a private chat, both numbers are theirs.
    if (chat.id !== bot.chatId || chat.type !== 'private' || from?.id !== bot.chatId || from.is_bot) return;
    await bot.typing().catch((err: unknown) => log.debug({ err }, 'could not show that an answer is coming'));
    await conversation.say({
      channel: this.#channel,
      messageId: String(id),
      // Someone else wrote a forwarded message, so it cannot tell the agent what to do.
      text: forwarded ? null : (text ?? null),
      sentAt: new Date(date * 1000),
    });
    await this.advance();
  }

  async #press({ id, data, message }: NonNullable<Update['callback_query']>): Promise<void> {
    const { bot, conversation, log } = this.#deps;
    const [, answer, proposalId] = /^profile:(yes|no):(\d{1,15})$/.exec(data ?? '') ?? [];
    if (!message || message.chat.id !== bot.chatId || !proposalId) return;
    const { text, asked } = conversation.answerProposal(Number(proposalId), answer === 'yes');
    // Telegram refuses this for an old press, for example after the server was off.
    await bot.answerPress(id, text).catch((err: unknown) => log.debug({ err }, 'could not answer a press'));
    try {
      const last = asked?.reply && toMessages(asked.reply.text).at(-1);
      // Editing removes the buttons.
      await bot.edit(message.message_id, last ? `${last}\n\n<b>${text}</b>` : text);
    } catch (err) {
      log.warn({ err }, 'could not show that the answer arrived');
    }
  }

  async #send({ id, reply, delivered }: Turn): Promise<void> {
    const { bot, conversation, sleep } = this.#deps;
    if (!reply) return;
    const messages = toMessages(reply.text);
    for (const [i, html] of messages.entries()) {
      if (i < delivered) continue;
      if (i > delivered) await sleep(BETWEEN_MESSAGES_MS);
      const isLast = i === messages.length - 1;
      const { proposalId } = reply;
      const sentAt = await bot.send(html, isLast && proposalId !== undefined
        ? [{ text: 'כן · Yes', data: `profile:yes:${proposalId}` }, { text: 'לא · No', data: `profile:no:${proposalId}` }]
        : []);
      // Telegram gives whole seconds. Take the end of it, so that a message of the same second came before.
      conversation.delivered(id, isLast ? DELIVERED : i + 1, new Date(sentAt.getTime() + 999));
    }
  }
}
