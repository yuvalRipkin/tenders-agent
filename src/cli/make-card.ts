// Makes the tender card: each threshold condition with its quote and page, and how the company stands.
// PAID: it calls models through the triage service. It reads downloaded documents and never asks mr.gov.il.
//
//   pnpm paid:triage-service                         in another terminal
//   pnpm tenders:documents 4000627050                once, in the hours of the site
//   pnpm paid:card 4000627050 --company data/company.json --max-cost 0.15
import { parseArgs } from 'node:util';
import { openDatabase } from '../store/database.ts';
import { Store } from '../store/store.ts';
import { makeCard, renderCard } from '../triage/card.ts';
import { TriageClient } from '../triage/client.ts';
import { loadCompany } from '../triage/company.ts';
import { DATABASE_FILE, DEFAULT_COMPANY, DOCUMENTS_FOLDER } from './files.ts';
import { parseDollars, triageUrl } from './settings.ts';

const { values, positionals } = parseArgs({
  options: { company: { type: 'string', default: DEFAULT_COMPANY }, 'max-cost': { type: 'string', default: '0.15' } },
  allowPositionals: true,
});
const [number, ...rest] = positionals;
if (!number || rest.length > 0) throw new Error('Name one publication number');
const company = loadCompany(values.company);
const maxCostUsd = parseDollars(values['max-cost'], '--max-cost');
const db = openDatabase(DATABASE_FILE);
try {
  const context = { store: new Store(db), client: new TriageClient(triageUrl()), folder: DOCUMENTS_FOLDER, now: () => new Date() };
  const { card, files } = await makeCard(context, number, company, maxCostUsd);
  console.log(renderCard(card, files));
  console.error(`Pages: ${card.pages}. Cost: $${card.costUsd.toFixed(4)}`);
} finally {
  db.close();
}
