import { describe, expect, it } from 'vitest';
import { TelegramBot, TelegramError, telegramFromEnvironment } from '../../src/telegram/bot.ts';
import { FakeTelegram } from '../helpers/telegram.ts';

describe('telegramFromEnvironment', () => {
  it('is off when nothing is set, also as empty lines of .env', () => {
    expect(telegramFromEnvironment({})).toBeNull();
    expect(telegramFromEnvironment({ TELEGRAM_BOT_TOKEN: '', TELEGRAM_CHAT_ID: '' })).toBeNull();
  });

  it('reads the token and the chat', () => {
    expect(telegramFromEnvironment({ TELEGRAM_BOT_TOKEN: '1:a-b_C', TELEGRAM_CHAT_ID: '42' })).toEqual({ token: '1:a-b_C', chatId: 42 });
  });

  it.each([
    ['only a token', '1:secret', ''],
    ['only a chat', '', '42'],
    ['a group', '1:secret', '-100123'],
    ['a public name', '1:secret', '@channel'],
    ['a broken token', '1:secret/../x', '42'],
  ])('refuses %s, without showing the token', (_, token, chat) => {
    const read = () => telegramFromEnvironment({ TELEGRAM_BOT_TOKEN: token, TELEGRAM_CHAT_ID: chat });
    expect(read).toThrow(/DEPLOY\.md/);
    expect(read).not.toThrow(/secret/);
  });
});

describe('TelegramBot', () => {
  const start = () => {
    const telegram = new FakeTelegram();
    return { telegram, bot: new TelegramBot({ token: FakeTelegram.token, chatId: 42 }, telegram.fetch) };
  };

  it('sends to the one chat it was set up with', async () => {
    const { telegram, bot } = start();
    await bot.send('hi', [{ text: 'Yes', data: 'y' }]);
    expect(telegram.calls).toEqual([
      {
        method: 'sendMessage', chat_id: 42, text: 'hi', parse_mode: 'HTML', link_preview_options: { is_disabled: true },
        reply_markup: { inline_keyboard: [[{ text: 'Yes', callback_data: 'y' }]] },
      },
    ]);
  });

  it('says why Telegram refused, and how long it asked to wait', async () => {
    const { telegram, bot } = start();
    telegram.failures.push(FakeTelegram.refusal(429, 7));
    const error = await bot.send('hi').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TelegramError);
    expect(error).toMatchObject({ message: 'sendMessage: 429 refused', retryAfterMs: 7_000 });
  });

  it('never shows the token when there is no answer', async () => {
    const { telegram, bot } = start();
    telegram.failures.push(new TypeError(`Failed to parse https://api.telegram.org/bot${FakeTelegram.token}/x`));
    const error = (await bot.send('hi').catch((e: unknown) => e)) as Error;
    expect(error).toBeInstanceOf(TelegramError);
    expect(`${error.message} ${error.stack} ${JSON.stringify(error)} ${String(error.cause)}`).not.toContain(FakeTelegram.token);
  });
});
