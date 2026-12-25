// Talk with the agent in the terminal, in free language. PAID: each message can call a model, up to
// CHAT_LIMITS, which it shares with Telegram. It reads the saved tenders and never asks mr.gov.il.
//
//   pnpm paid:chat --profile profiles/software.json
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { Conversation } from '../chat/conversation.ts';
import { createLogger } from '../log.ts';
import { connectChatModel, modelFromEnvironment } from '../models/provider.ts';
import { loadProfile } from '../profile.ts';
import { ChatStore } from '../store/chat-store.ts';
import { openDatabase } from '../store/database.ts';
import { TenderStore } from '../store/store.ts';
import { unescapeMarkdown } from '../text.ts';

const { values } = parseArgs({ options: { profile: { type: 'string', default: 'profiles/software.json' } } });
const profile = loadProfile(values.profile);
modelFromEnvironment();
const db = openDatabase('data/agent.sqlite');
// The lines about each message would be in the way here.
const log = createLogger();
log.level = 'warn';
const conversation = new Conversation({
  store: new TenderStore(db),
  chat: new ChatStore(db),
  connect: connectChatModel,
  profile,
  now: () => new Date(),
  log,
});

const terminal = createInterface({ input: process.stdin, output: process.stdout });
terminal.setPrompt('\n> ');
terminal.prompt();
for await (const line of terminal) {
  if (line.trim()) {
    const turn = await conversation.say({ channel: 'terminal', text: line });
    if (turn?.reply) {
      console.log(`\n${unescapeMarkdown(turn.reply.text)}`);
      conversation.delivered(turn.id);
    }
  }
  terminal.prompt();
}
db.close();
