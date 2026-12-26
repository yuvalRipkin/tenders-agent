// Reads the site and runs the agent once a day, until it is stopped. PAID: each run calls a model, up to the budget.
// With Telegram, it also answers messages at any hour. PAID too, up to CHAT_LIMITS a day.
// This is what the Docker image starts. The settings come from the environment: see env.example.
import { spawn, type ChildProcess } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { once } from 'node:events';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { SqliteSaver } from '@langchain/langgraph-checkpoint-sqlite';
import { Conversation } from '../chat/conversation.ts';
import { parseRunTime, runDaily } from '../daily/schedule.ts';
import { langSmithFromEnvironment } from '../langsmith/send.ts';
import { createLogger } from '../log.ts';
import { connectChatModel, modelFromEnvironment } from '../models/provider.ts';
import { loadProfile } from '../profile.ts';
import { openDatabase } from '../store/database.ts';
import { Store } from '../store/store.ts';
import { TelegramBot, telegramFromEnvironment, type TelegramSettings } from '../telegram/bot.ts';
import { runMessenger } from '../telegram/messenger.ts';
import { readReminderMode } from '../telegram/reminders.ts';
import { DEFAULT_PROFILE, DATABASE_FILE, CHECKPOINT_FILE } from './files.ts';
import { readMaxCost } from './settings.ts';

const profile = process.env['PROFILE'] || DEFAULT_PROFILE;
const runMinute = parseRunTime(process.env['RUN_AT_UTC'] || '04:15');

// A wrong setting should show now, not at the first run.
const profileOfFile = loadProfile(profile);
modelFromEnvironment();
readMaxCost();
langSmithFromEnvironment();
const telegram = telegramFromEnvironment();
const reminders = { mode: readReminderMode(), profileId: profileOfFile.id };
const log = createLogger();

let child: ChildProcess | null = null;
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    child?.kill(signal);
    process.exit(0);
  });
}

function fromStore<T>(read: (store: Store) => T): T {
  const db = openDatabase(DATABASE_FILE);
  try {
    return read(new Store(db));
  } finally {
    db.close();
  }
}

/** Only looks up the name, and requests nothing from the site. */
async function isOnline(): Promise<boolean> {
  return lookup('mr.gov.il').then(() => true, () => false);
}

/** Runs a script in its own process. Gives null when it worked, or how it ended. */
async function runScript(name: string, ...args: string[]): Promise<string | null> {
  // Neither script sends a message, so they do not get the token.
  const env = { ...process.env };
  delete env['TELEGRAM_BOT_TOKEN'];
  child = spawn(process.execPath, [path.join(import.meta.dirname, name), ...args], { stdio: 'inherit', env });
  const [code, signal] = (await once(child, 'exit')) as [number | null, string | null];
  child = null;
  return code === 0 ? null : `${name}: ${signal ?? `exit code ${code}`}`;
}

/** Sends alerts, approved reports and reminders, and answers messages. A failure here must not stop the daily runs. */
async function startMessenger(settings: TelegramSettings): Promise<void> {
  const db = openDatabase(DATABASE_FILE);
  const store = new Store(db);
  await runMessenger({
    bot: new TelegramBot(settings),
    store,
    conversation: new Conversation({
      store,
      connect: connectChatModel,
      profile: profileOfFile,
      now: () => new Date(),
      log,
    }),
    checkpointer: SqliteSaver.fromConnString(CHECKPOINT_FILE),
    now: () => new Date(),
    sleep,
    log,
    reminders,
  });
}

if (telegram) {
  startMessenger(telegram).catch((err: unknown) => log.error({ err }, 'Telegram stopped, and the daily runs go on without it'));
} else {
  log.warn('Telegram is not set up, so no report or alert is sent');
}

await runDaily({
  runMinute,
  now: () => new Date(),
  sleep,
  isDone: (day) => fromStore((store) => store.days.isDayDone(day)),
  isOnline,
  isSynced: (day) => fromStore((store) => store.days.syncedOn(day) !== null),
  sync: () => runScript('sync-tenders.ts'),
  willRetry: (day) => fromStore((store) => store.days.runToRetry(day) !== null),
  // A new run reads its budget from the environment by itself. A retry keeps the one it had.
  run: (day) => {
    const failed = fromStore((store) => store.days.runToRetry(day));
    return failed ? runScript('run-agent.ts', '--resume', failed) : runScript('run-agent.ts', '--profile', profile, '--automatic');
  },
  log,
});
