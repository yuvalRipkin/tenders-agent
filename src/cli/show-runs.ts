// Shows the last runs with their numbers, or the report or the trace of one. Free: it only reads the
// database, and calls no model.
//
//   pnpm runs:show
//   pnpm runs:show <run id>
//   pnpm runs:show <run id> --trace    every step, model call and tool call, and why each tender
//                                      was removed or matched
import { parseArgs } from 'node:util';
import { renderRuns, renderTrace, runNumbers } from '../graph/trace-view.ts';
import { openDatabase } from '../store/database.ts';
import { Store } from '../store/store.ts';
import { DATABASE_FILE } from './files.ts';

const { values, positionals } = parseArgs({ options: { trace: { type: 'boolean', default: false } }, allowPositionals: true });
const id = positionals[0];
if (values.trace && !id) throw new Error('Use --trace with the id of a run');
const db = openDatabase(DATABASE_FILE);
try {
  const store = new Store(db);
  if (id) {
    const run = store.runs.getRun(id);
    if (!run) throw new Error(`No run ${id}`);
    if (values.trace) console.log(renderTrace(run, store.runs.runEvents(id), (number) => store.tenders.getTender(number)?.title ?? null));
    else console.log(run.report ?? `No report. The run is ${run.status}: ${run.error ?? 'no error was saved'}`);
  } else {
    console.log(renderRuns(store.runs.recentRuns(14).map((run) => ({ run, numbers: runNumbers(run, store.runs.runEvents(run.id)) }))));
  }
} finally {
  db.close();
}
