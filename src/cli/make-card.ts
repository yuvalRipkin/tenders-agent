// Makes the tender card: each threshold condition with its quote and page, and how the company stands.
// PAID: it calls models through the triage service. It reads downloaded documents and never asks mr.gov.il.
//
//   pnpm paid:triage-service                         in another terminal
//   pnpm tenders:documents 4000627050                once, in the hours of the site
//   pnpm paid:card 4000627050 --max-cost 0.15
//
// It checks against the facts that the person gave in the conversation for --profile, or against --company
// when that names a file. While neither is there, it uses the made-up company.
import { parseArgs } from 'node:util';
import { openDatabase } from '../store/database.ts';
import { Store } from '../store/store.ts';
import { makeCard, renderCard } from '../triage/card.ts';
import { TriageClient } from '../triage/client.ts';
import { isEmptyCompany, loadCompany } from '../company.ts';
import { loadBusinesses } from '../profile.ts';
import { DATABASE_FILE, DEFAULT_COMPANY, DEFAULT_PROFILE, DOCUMENTS_FOLDER } from './files.ts';
import { parseDollars, triageUrl } from './settings.ts';

const { values, positionals } = parseArgs({
  options: {
    company: { type: 'string' },
    profile: { type: 'string', default: process.env['PROFILE'] || DEFAULT_PROFILE },
    'max-cost': { type: 'string', default: '0.15' },
  },
  allowPositionals: true,
});
const [number, ...rest] = positionals;
if (!number || rest.length > 0) throw new Error('Name one publication number');
const ofFile = values.company === undefined ? null : loadCompany(values.company);
const [{ profile: { id: profileId } }, ...others] = loadBusinesses(values.profile);
if (others.length > 0 && !ofFile) throw new Error('PROFILE names several businesses. Choose one with --profile <file>');
const maxCostUsd = parseDollars(values['max-cost'], '--max-cost');
const db = openDatabase(DATABASE_FILE);
try {
  const store = new Store(db);
  const saved = store.chat.savedCompany(profileId);
  const own = ofFile ?? (saved && !isEmptyCompany(saved) ? saved : null);
  const company = own ?? loadCompany(DEFAULT_COMPANY);
  if (!own) console.error('Checked against a made-up company. Tell the agent about yours in the conversation.');
  const context = { store, client: new TriageClient(triageUrl()), folder: DOCUMENTS_FOLDER, now: () => new Date() };
  const { card, files } = await makeCard(context, number, company, maxCostUsd);
  console.log(renderCard(card, files));
  console.error(`Pages: ${card.pages}. Cost: $${card.costUsd.toFixed(4)}`);
} finally {
  db.close();
}
