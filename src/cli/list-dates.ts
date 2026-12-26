// Lists every date of a tender and every paper to hand in, with quotes and pages. PAID: it calls models
// through the triage service. It reads downloaded documents and never asks mr.gov.il.
//
//   pnpm paid:triage-service                         in another terminal
//   pnpm paid:dates 4000627050
import { parseArgs } from 'node:util';
import { israelDate } from '../israel-time.ts';
import { openDatabase } from '../store/database.ts';
import { Store } from '../store/store.ts';
import { TriageClient } from '../triage/client.ts';
import { listDatesAndPapers, renderDatesAndPapers } from '../triage/dates-and-papers.ts';
import { DATABASE_FILE, DOCUMENTS_FOLDER } from './files.ts';
import { parseDollars, triageUrl } from './settings.ts';

const { values, positionals } = parseArgs({ options: { 'max-cost': { type: 'string', default: '0.09' } }, allowPositionals: true });
const [number, ...rest] = positionals;
if (!number || rest.length > 0) throw new Error('Name one publication number');
const maxCostUsd = parseDollars(values['max-cost'], '--max-cost');
const db = openDatabase(DATABASE_FILE);
try {
  const context = { store: new Store(db), client: new TriageClient(triageUrl()), folder: DOCUMENTS_FOLDER, now: () => new Date() };
  const { list, files } = await listDatesAndPapers(context, number, maxCostUsd);
  console.log(renderDatesAndPapers(list, files, israelDate(new Date())));
  console.error(`Pages: ${list.pages}. Cost: $${list.costUsd.toFixed(4)}`);
} finally {
  db.close();
}
