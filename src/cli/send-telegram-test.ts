// Sets up Telegram: finds the number of your chat, or sends one test message to it. It SENDS, so
// only a person runs it. The two settings come from the environment: see DEPLOY.md.
//
//   node src/cli/send-telegram-test.ts
import { checkToken, getUpdates, telegramFromEnvironment, TelegramBot } from '../telegram/bot.ts';

const token = process.env['TELEGRAM_BOT_TOKEN'];
if (!token) throw new Error('Set TELEGRAM_BOT_TOKEN first. See DEPLOY.md');

if (process.env['TELEGRAM_CHAT_ID']) {
  const settings = telegramFromEnvironment();
  if (settings) await new TelegramBot(settings).send('בדיקה: סוכן המכרזים מחובר לצ׳אט הזה.');
  console.log('Sent. The test message should be in your chat with the bot.');
} else {
  console.log('Open your bot in Telegram, press Start and send it any message. Waiting for 2 minutes...');
  const chats = new Map<number, string>();
  let offset = 0;
  for (let end = Date.now() + 120_000; chats.size === 0 && Date.now() < end; ) {
    for (const { update_id: id, message } of await getUpdates(checkToken(token), offset, ['message'], 20)) {
      offset = id + 1;
      if (message?.chat.type === 'private') chats.set(message.chat.id, message.chat.first_name ?? 'no name');
    }
  }
  if (chats.size === 0) throw new Error('No message arrived. Check that you wrote to this bot, and try again.');
  for (const [id, name] of chats) console.log(`TELEGRAM_CHAT_ID=${id}   (${name})`);
  console.log('Copy the line with your own name to .env, without the name.');
}
