// Runs the agent once a day, until it is stopped. PAID: each run calls a model, up to the budget.
// This is what the Docker image starts. The settings come from the environment: see env.example.
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { modelFromEnvironment } from '../models/provider.ts';
import { loadProfile } from '../profile.ts';
import { nextRunAt, parseRunTime } from '../schedule.ts';
import { openDatabase } from '../store/database.ts';
import { TenderStore } from '../store/store.ts';

const profile = process.env['PROFILE'] || 'profiles/software.json';
const maxCost = process.env['MAX_COST_USD'] || '0.05';
const runMinute = parseRunTime(process.env['RUN_AT_UTC'] || '04:15');

// A wrong setting should show now, not at the first run.
loadProfile(profile);
modelFromEnvironment();
if (!(Number(maxCost) > 0)) throw new Error('MAX_COST_USD must be a number of dollars above 0');

let run: ChildProcess | null = null;
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    run?.kill(signal);
    process.exit(0);
  });
}

function lastRunInDatabase(): Date | null {
  const db = openDatabase('data/agent.sqlite');
  try {
    return new TenderStore(db).lastRunStartedAt();
  } finally {
    db.close();
  }
}

// A run can fail before it reaches the database, so remember the attempt here too.
let lastAttempt: Date | null = null;
function lastRun(): Date | null {
  const saved = lastRunInDatabase();
  return saved && lastAttempt && saved < lastAttempt ? lastAttempt : (saved ?? lastAttempt);
}

let announced = 0;
for (;;) {
  const now = new Date();
  const next = nextRunAt(now, runMinute, lastRun());
  if (next > now) {
    if (next.getTime() !== announced) console.error(`Next run: ${next.toISOString()}`);
    announced = next.getTime();
    // Short sleeps, because a long one is late after the host was suspended or its clock changed.
    await sleep(Math.min(next.getTime() - now.getTime(), 60_000));
    continue;
  }
  lastAttempt = now;
  const script = path.join(import.meta.dirname, 'run-agent.ts');
  run = spawn(process.execPath, [script, '--profile', profile, '--max-cost', maxCost], { stdio: 'inherit' });
  const [code, signal] = (await once(run, 'exit')) as [number | null, string | null];
  run = null;
  // Not tried again by itself: a failed run may have been billed, so a person decides.
  if (code !== 0) console.error(`The run failed (${signal ?? `exit code ${code}`}). DEPLOY.md says how to continue it.`);
}
