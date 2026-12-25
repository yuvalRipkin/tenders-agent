// Reads the site and runs the agent once a day, until it is stopped. PAID: each run calls a model, up to the budget.
// This is what the Docker image starts. The settings come from the environment: see env.example.
import { spawn, type ChildProcess } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { once } from 'node:events';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { readMaxCost } from '../budget.ts';
import { createLogger } from '../log.ts';
import { modelFromEnvironment } from '../models/provider.ts';
import { loadProfile } from '../profile.ts';
import { parseRunTime, runDaily } from '../schedule.ts';
import { openDatabase } from '../store/database.ts';
import { TenderStore } from '../store/store.ts';

const profile = process.env['PROFILE'] || 'profiles/software.json';
const runMinute = parseRunTime(process.env['RUN_AT_UTC'] || '04:15');

// A wrong setting should show now, not at the first run.
loadProfile(profile);
modelFromEnvironment();
readMaxCost();

let child: ChildProcess | null = null;
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    child?.kill(signal);
    process.exit(0);
  });
}

function fromStore<T>(read: (store: TenderStore) => T): T {
  const db = openDatabase('data/agent.sqlite');
  try {
    return read(new TenderStore(db));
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
  child = spawn(process.execPath, [path.join(import.meta.dirname, name), ...args], { stdio: 'inherit' });
  const [code, signal] = (await once(child, 'exit')) as [number | null, string | null];
  child = null;
  return code === 0 ? null : `${name}: ${signal ?? `exit code ${code}`}`;
}

await runDaily({
  runMinute,
  now: () => new Date(),
  sleep,
  isDone: (day) => fromStore((store) => store.isDayDone(day)),
  isOnline,
  isSynced: (day) => fromStore((store) => store.syncedOn(day) !== null),
  sync: () => runScript('sync-tenders.ts'),
  willRetry: (day) => fromStore((store) => store.runToRetry(day) !== null),
  // A new run reads its budget from the environment by itself. A retry keeps the one it had.
  run: (day) => {
    const failed = fromStore((store) => store.runToRetry(day));
    return failed ? runScript('run-agent.ts', '--resume', failed) : runScript('run-agent.ts', '--profile', profile, '--automatic');
  },
  log: createLogger(),
});
