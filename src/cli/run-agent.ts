// Runs the agent on live tenders and prints the report. PAID: it calls a model, up to the budget
// of the run. It reads mr.gov.il, so it works only inside the visiting hours.
//
//   pnpm paid:run --profile profiles/software.json
//   pnpm paid:run --resume <run id>            after a run that failed
//   pnpm paid:run --resume <run id> --crashed  after a run that was killed and works no more
import { parseArgs } from 'node:util';
import { SqliteSaver } from '@langchain/langgraph-checkpoint-sqlite';
import { TendersAgent } from '../graph/run.ts';
import { renderResult } from '../graph/report.ts';
import { runMetrics } from '../graph/state.ts';
import { createAgentModels } from '../models/agent-models.ts';
import { modelFromEnvironment } from '../models/provider.ts';
import { loadProfile } from '../profile.ts';
import { MrGovIlSource } from '../source/mr-gov-il/source.ts';
import { isVisitAllowed, PoliteFetcher } from '../source/polite-fetcher.ts';
import { openDatabase } from '../store/database.ts';
import { TenderStore } from '../store/store.ts';

const { values } = parseArgs({
  options: { profile: { type: 'string' }, resume: { type: 'string' }, crashed: { type: 'boolean', default: false } },
});
if (!values.profile === !values.resume) throw new Error('Use --profile <file> or --resume <run id>');

// Everything that can stop the run is checked before the first paid call.
const profile = values.profile ? loadProfile(values.profile) : null;
const models = createAgentModels(modelFromEnvironment());
// A resumed run may need no more pages. If it does, it reports what it has.
if (profile && !isVisitAllowed(new Date())) {
  throw new Error('mr.gov.il allows visits only from 04:00 to 08:45 UTC. Nothing was paid.');
}

const db = openDatabase('data/agent.sqlite');
const checkpointer = SqliteSaver.fromConnString('data/checkpoints.sqlite');
const agent = new TendersAgent({
  store: new TenderStore(db),
  source: new MrGovIlSource(new PoliteFetcher({ cacheDir: 'data/mr-gov-il' })),
  models,
  checkpointer,
});

const runId = values.resume ?? crypto.randomUUID();
console.error(`Run ${runId}`);
try {
  const state = profile ? await agent.start(profile, runId) : await agent.resume(runId, { crashed: values.crashed });
  console.log(renderResult(state));
  console.error(JSON.stringify({ ...runMetrics(state), searched: state.searched }, null, 2));
  if (state.sourceFailure) console.error(`The source failed: ${state.sourceFailure}`);
  if (state.problems.length > 0) console.error(`Problems:\n- ${state.problems.join('\n- ')}`);
} catch (error) {
  console.error(`To continue this run: pnpm paid:run --resume ${runId}`);
  throw error;
} finally {
  checkpointer.db.close();
  db.close();
}
