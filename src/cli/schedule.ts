// Runs the agent once a day, until it is stopped. PAID: each run calls a model, up to the budget.
// This is what the Docker image starts. The settings come from the environment: see env.example.
import { spawn, type ChildProcess } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { once } from 'node:events';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { modelFromEnvironment } from '../models/provider.ts';
import { loadProfile } from '../profile.ts';
import { nextRunAt, parseRunTime } from '../schedule.ts';
import { openDatabase } from '../store/database.ts';
import { TenderStore } from '../store/store.ts';

const MINUTE_MS = 60_000;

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

let announced = 0;
for (;;) {
  const now = new Date();
  const next = nextRunAt(now, runMinute, ranOn(now));
  if (next > now) {
    if (next.getTime() !== announced) console.error(`Next run: ${next.toISOString()}`);
    announced = next.getTime();
    // Short sleeps, because a long one is late after the host was suspended or its clock changed.
    await sleep(Math.min(next.getTime() - now.getTime(), MINUTE_MS));
    continue;
  }
  // A host that just woke up may have no network yet. A run would fail and use up the day.
  if (!(await isOnline())) {
    console.error('No network yet. Trying again in a minute.');
    await sleep(MINUTE_MS);
    continue;
  }
  const script = path.join(import.meta.dirname, 'run-agent.ts');
  run = spawn(process.execPath, [script, '--profile', profile, '--max-cost', maxCost], { stdio: 'inherit' });
  const [code, signal] = (await once(run, 'exit')) as [number | null, string | null];
  run = null;
  if (code === 0) continue;
  const reason = signal ?? `exit code ${code}`;
  if (ranOn(now)) {
    // Not tried again by itself: it may have been billed, so a person decides.
    console.error(`The run failed (${reason}). DEPLOY.md says how to continue it.`);
  } else {
    // A run is saved before its first paid call, so this one cost nothing. Another run may be working.
    console.error(`The run could not begin (${reason}). Trying again in 10 minutes.`);
    await sleep(10 * MINUTE_MS);
  }
}
