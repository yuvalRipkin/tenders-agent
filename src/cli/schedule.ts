// Reads the site once a day and then runs the agent for each business in PROFILE, until it is stopped.
// PAID: each run calls a model, up to the budget.
// With Telegram, it also answers messages at any hour. PAID too, up to CHAT_LIMITS a day.
// This is what the Docker image starts. The settings come from the environment: see env.example.
import { spawn, type ChildProcess } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { once } from 'node:events';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { SqliteSaver } from '@langchain/langgraph-checkpoint-sqlite';
import { Businesses } from '../chat/businesses.ts';
import { takeDuty } from '../daily/handover.ts';
import { doRuns, parseRunTime, runDaily } from '../daily/schedule.ts';
import { langSmithFromEnvironment } from '../langsmith/send.ts';
import { createLogger } from '../log.ts';
import { connectChatModel, modelFromEnvironment } from '../models/provider.ts';
import { loadBusinesses } from '../profile.ts';
import { needsMigration, openDatabase, tryMigration } from '../store/database.ts';
import { utcDay } from '../store/days.ts';
import { Store } from '../store/store.ts';
import { TelegramBot, telegramFromEnvironment, type TelegramSettings } from '../telegram/bot.ts';
import { runMessenger } from '../telegram/messenger.ts';
import { readReminderMode } from '../telegram/reminders.ts';
import { DEFAULT_PROFILE, DATABASE_FILE, CHECKPOINT_FILE, READY_FILE } from './files.ts';
import { readMaxCost } from './settings.ts';

const runMinute = parseRunTime(process.env['RUN_AT_UTC'] || '04:15');

// A wrong setting should show now, not at the first run.
const businesses = loadBusinesses(process.env['PROFILE'] || DEFAULT_PROFILE);
const profileIds = businesses.map(({ profile }) => profile.id);
modelFromEnvironment();
readMaxCost();
langSmithFromEnvironment();
const telegram = telegramFromEnvironment();
const reminders = readReminderMode();
const log = createLogger();
tryMigration(DATABASE_FILE);

// An update sends this to the old container (see deploy/update.sh). It finishes what it is doing, and ends.
const handingOver = new AbortController();
const handOver = handingOver.signal;
process.once('SIGUSR2', () => {
  log.info('handing over to a new container');
  handingOver.abort();
});
/** Ends early at a handover. */
const sleep = (ms: number) => wait(ms, undefined, { signal: handOver }).catch(() => undefined);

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

/** True while `docker compose exec` runs one of our commands in this container. */
function isCommandOpen(): boolean {
  if (!existsSync('/proc')) return false;
  return readdirSync('/proc').some((pid) => {
    if (!/^\d+$/.test(pid) || Number(pid) === process.pid) return false;
    try {
      return readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('src/cli/');
    } catch {
      return false; // It ended meanwhile.
    }
  });
}

/** Sends alerts, approved reports and reminders, and answers messages. A failure here must not stop the daily runs. */
async function startMessenger(settings: TelegramSettings): Promise<void> {
  const db = openDatabase(DATABASE_FILE);
  const store = new Store(db);
  await runMessenger({
    bot: new TelegramBot(settings),
    store,
    businesses,
    conversation: new Businesses(businesses, { store, connect: connectChatModel, now: () => new Date(), log }),
    checkpointer: SqliteSaver.fromConnString(CHECKPOINT_FILE),
    now: () => new Date(),
    sleep,
    log,
    reminders,
    handOver,
  });
}

// Only now, so that an update never stops a working container for one that cannot start.
writeFileSync(READY_FILE, '');
// The locks are beside the database, so it has to exist.
if (!existsSync(DATABASE_FILE)) openDatabase(DATABASE_FILE).close();
const duty = { databaseFile: DATABASE_FILE, sleep, log, handOver };
const dailyDuty = takeDuty('daily', duty);
const messagesDuty = telegram ? takeDuty('messages', duty) : Promise.resolve(null);
// The first use changes the tables, so the old container must have finished with them.
if (needsMigration(DATABASE_FILE)) await Promise.all([dailyDuty, messagesDuty]);

const messages = messagesDuty.then(async (release) => {
  if (!telegram || !release) return;
  await startMessenger(telegram)
    .catch((err: unknown) => log.error({ err }, 'Telegram stopped, and the daily runs go on without it'));
  release();
});
if (!telegram) log.warn('Telegram is not set up, so no report or alert is sent');

const releaseDaily = await dailyDuty;
if (releaseDaily) await runDaily({
  runMinute,
  now: () => new Date(),
  sleep,
  isDone: (day) => fromStore((store) => store.days.isDayDone(day, profileIds)),
  isOnline,
  isSynced: (day) => fromStore((store) => store.days.syncedOn(day) !== null),
  sync: () => runScript('sync-tenders.ts'),
  willRetry: (day) => fromStore((store) => store.days.dueRuns(day, profileIds).some(({ resume }) => resume !== null)),
  // A new run reads its budget from the environment by itself. A retry keeps the one it had.
  run: async (day) => {
    let isAnyGood = false;
    const failure = await doRuns(fromStore((store) => store.days.dueRuns(day, profileIds)), async ({ profileId, resume }) => {
      const { file } = businesses.find(({ profile }) => profile.id === profileId)!;
      const failed = await (resume ? runScript('run-agent.ts', '--resume', resume) : runScript('run-agent.ts', '--profile', file, '--automatic'));
      isAnyGood ||= failed === null;
      return failed;
    // The new container does the rest. After midnight in UTC, a run would count for the next day.
    }, () => !handOver.aborted && utcDay(new Date()) === utcDay(day));
    // After the reports, which do not need it. When it fails, the tenders wait for the next day.
    if (isAnyGood && !handOver.aborted) {
      const unsorted = await runScript('sort-tenders.ts');
      if (unsorted !== null) log.warn({ failure: unsorted }, 'the new tenders were not sorted by type of business');
    }
    return failure;
  },
  log,
  handOver,
});
releaseDaily?.();
await messages;
// This container ends with the schedule, and a command that a person opened in it would end too.
while (isCommandOpen()) await wait(1_000);
log.info('handed over');
process.exit(0);
