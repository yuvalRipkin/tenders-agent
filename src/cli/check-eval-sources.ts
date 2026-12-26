// Finds again, in the downloaded documents, the words that each eval case says it read there. FREE: no model
// and no request to mr.gov.il. The documents are not in git, so this is not part of `pnpm verify`.
//
//   pnpm evals:sources --documents data/documents
import { existsSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadArea } from '../eval/cases.ts';
import { readTenderPages, standsOnPage } from '../eval/pages.ts';
import { DOCUMENTS_FOLDER } from './files.ts';

const { values } = parseArgs({ options: { documents: { type: 'string', default: DOCUMENTS_FOLDER } } });

const anchors = new Map<string, { id: string; page: number | null; quote: string }[]>();
const add = (tender: string, cases: readonly { id: string; anchor: { page: number | null; quote: string } }[]) =>
  anchors.set(tender, [...(anchors.get(tender) ?? []), ...cases.map(({ id, anchor }) => ({ id, ...anchor }))]);
for (const { content } of loadArea('card')) add(content.tender, content.conditions);
for (const { content } of loadArea('dates-and-papers')) add(content.tender, [...content.dates, ...content.papers]);
for (const { content } of loadArea('questions')) {
  for (const { id, tender, expect } of content) if (expect.answer !== null) add(tender, [{ id, anchor: expect.anchor }]);
}

let checked = 0;
const missing: string[] = [];
const noDocuments: string[] = [];
for (const [tender, wanted] of [...anchors].sort()) {
  if (!existsSync(path.join(values.documents, tender))) {
    noDocuments.push(tender);
    continue;
  }
  const documents = await readTenderPages(values.documents, tender);
  for (const { id, page, quote } of wanted) {
    checked += 1;
    if (!standsOnPage(documents, page, quote)) missing.push(`${id}: not on ${page === null ? 'any page' : `page ${page}`}: ${quote.slice(0, 80)}`);
  }
}
console.log(`${checked} quotes looked for, ${missing.length} not found.`);
if (noDocuments.length > 0) console.log(`No documents here for: ${noDocuments.join(', ')}`);
for (const line of missing) console.log(line);
if (missing.length > 0 || checked === 0) process.exitCode = 1;
