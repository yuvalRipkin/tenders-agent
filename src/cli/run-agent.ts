// Runs the agent on the saved tenders and prints the report. PAID: it calls a model, up to the
// budget of the run. It never asks mr.gov.il, so it works at any hour. Run `pnpm tenders:sync` first.
// The report goes to stdout, and the log of the run to stderr (see DESIGN.md).
//
//   pnpm paid:run --profile profiles/software.json
//   pnpm paid:run --resume <run id>    after a run that failed or was killed
//   --automatic                        only for the daily schedule, which may retry the run once
//   --max-cost 0.04                    stops looking at this many dollars, instead of MAX_COST_USD
//                                      or the default. The step that passes it can add up to
//                                      about $0.05.
import { parseArgs } from 'node:util';
import { SqliteSaver } from '@langchain/langgraph-checkpoint-sqlite';
import { renderResult } from '../graph/report.ts';
import { TendersAgent } from '../graph/run.ts';
import { runMetrics } from '../graph/state.ts';
import { langSmithFromEnvironment, sendTraces } from '../langsmith/send.ts';
import { createLogger } from '../log.ts';
import { createAgentModels } from '../models/agent-models.ts';
import { modelFromEnvironment } from '../models/provider.ts';
import { loadProfile } from '../profile.ts';
import { openDatabase } from '../store/database.ts';
import { Store } from '../store/store.ts';
import { DATABASE_FILE, CHECKPOINT_FILE } from './files.ts';
import { readMaxCost } from './settings.ts';

const { values } = parseArgs({
  options: { profile: { type: 'string' }, resume: { type: 'string' }, 'max-cost': { type: 'string' }, automatic: { type: 'boolean', default: false } },
});
if (!values.profile === !values.resume) throw new Error('Use --profile <file> or --resume <run id>');
if (values.resume && values['max-cost']) throw new Error('A resumed run keeps the budget it started with, so leave out --max-cost');

// A resumed run ignores the limits given here, so a wrong MAX_COST_USD must not stop it.
const limits = values.resume ? {} : { maxCostUsd: readMaxCost(values['max-cost']) };

// Everything that can stop the run is checked before the first paid call.
const file = values.profile ? loadProfile(values.profile) : null;
const langSmith = langSmithFromEnvironment();
const runId = values.resume ?? crypto.randomUUID();
const models = createAgentModels(
  modelFromEnvironment(process.env, undefined, undefined, (usd) => store.runs.setPendingCost(runId, usd)),
);

const db = openDatabase(DATABASE_FILE);
const checkpointer = SqliteSaver.fromConnString(CHECKPOINT_FILE);
const store = new Store(db);
const sync = store.tenders.lastSync();
if (!sync) throw new Error('No tenders are saved yet. Run `pnpm tenders:sync` first. Nothing was paid.');
const log = createLogger();
// A change that the person accepted in the conversation counts before the file.
const { profile, fileChanged } = file ? store.chat.currentProfile(file) : { profile: null, fileChanged: false };
if (fileChanged) log.warn({ file: values.profile }, 'the profile file was edited after a change in the conversation, which still counts. See DESIGN.md');
const agent = new TendersAgent({
  store,
  models,
  checkpointer,
  limits,
  log,
});

let state;
try {
  state = profile ? await agent.start(profile, runId, { automatic: values.automatic }) : await agent.resume(runId);
} catch {
  // The agent logged the error. A run that could not begin, because another one is working, has
  // nothing to continue.
  if (store.runs.getRun(runId)) log.info({ runId, command: `pnpm paid:run --resume ${runId}` }, 'the run can be resumed');
  process.exitCode = 1;
}
// The report comes first, because sending the trace can take a while.
if (state) console.log(renderResult(state, runMetrics(state), sync));
if (langSmith) await sendTraces({ store, settings: langSmith, now: () => new Date(), log });
checkpointer.db.close();
db.close();
