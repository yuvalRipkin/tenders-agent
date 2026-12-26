// Answers a question from the documents of one tender, with quotes and pages. PAID: it calls models
// through the triage service. It reads downloaded documents and never asks mr.gov.il.
//
//   pnpm paid:triage-service                         in another terminal
//   pnpm paid:ask 4000627050 "מה סכום הערבות?"
import { parseArgs } from 'node:util';
import { openDatabase } from '../store/database.ts';
import { Store } from '../store/store.ts';
import { TriageClient } from '../triage/client.ts';
import { askTender, renderAnswer } from '../triage/question.ts';
import { DATABASE_FILE, DOCUMENTS_FOLDER } from './files.ts';
import { parseDollars, triageUrl } from './settings.ts';

const { values, positionals } = parseArgs({ options: { 'max-cost': { type: 'string', default: '0.02' } }, allowPositionals: true });
const [number, question, ...rest] = positionals;
if (!number || !question || rest.length > 0) throw new Error('Name one publication number, and one question in quotes');
const maxCostUsd = parseDollars(values['max-cost'], '--max-cost');
const db = openDatabase(DATABASE_FILE);
try {
  const context = { store: new Store(db), client: new TriageClient(triageUrl()), folder: DOCUMENTS_FOLDER, now: () => new Date() };
  const { answer, files } = await askTender(context, number, question, maxCostUsd);
  console.log(renderAnswer(answer, files));
  console.error(`Cost: $${answer.costUsd.toFixed(4)}`);
} finally {
  db.close();
}
