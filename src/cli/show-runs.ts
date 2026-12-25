// Shows the last runs, or the report of one. Free: it only reads the database.
//
//   node src/cli/show-runs.ts
//   node src/cli/show-runs.ts <run id>
import { openDatabase } from '../store/database.ts';
import { TenderStore } from '../store/store.ts';

const id = process.argv[2];
const db = openDatabase('data/agent.sqlite');
try {
  const store = new TenderStore(db);
  if (id) {
    const run = store.getRun(id);
    if (!run) throw new Error(`No run ${id}`);
    console.log(run.report ?? `No report. The run is ${run.status}: ${run.error ?? 'no error was saved'}`);
  } else {
    for (const run of store.recentRuns(14)) {
      const cost = run.metrics ? `$${run.metrics.costUsd.toFixed(4)}` : '';
      console.log([run.startedAt, run.id, run.status, cost, run.error ?? ''].join('  ').trimEnd());
    }
  }
} finally {
  db.close();
}
