// Runs the agent once a day, until it is stopped. PAID: each run calls a model, up to the budget.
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

let run: ChildProcess | null = null;
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    run?.kill(signal);
    process.exit(0);
  });
}

function ranOn(day: Date): boolean {
  const db = openDatabase('data/agent.sqlite');
  try {
    return new TenderStore(db).hasRunOn(day);
  } finally {
    db.close();
  }
}

/** Only looks up the name, and requests nothing from the site. */
async function isOnline(): Promise<boolean> {
  return lookup('mr.gov.il').then(() => true, () => false);
}

async function runAgent(): Promise<string | null> {
  // It reads the budget from the environment by itself.
  const script = path.join(import.meta.dirname, 'run-agent.ts');
  run = spawn(process.execPath, [script, '--profile', profile], { stdio: 'inherit' });
  const [code, signal] = (await once(run, 'exit')) as [number | null, string | null];
  run = null;
  return code === 0 ? null : (signal ?? `exit code ${code}`);
}

await runDaily({
  runMinute,
  now: () => new Date(),
  sleep,
  ranOn,
  isOnline,
  run: runAgent,
  log: createLogger(),
});
