// Tells the person in Telegram that a new version did not start. It SENDS, so only deploy/update.sh runs
// it, in the container of the version that still works. Without Telegram it does nothing.
//
//   node src/cli/send-update-failed.ts <commit>
import { TelegramBot, telegramFromEnvironment } from '../telegram/bot.ts';
import { updateFailedText } from '../telegram/text.ts';

const settings = telegramFromEnvironment();
if (settings) await new TelegramBot(settings).send(updateFailedText(process.argv[2] ?? ''));
