// Downloads the documents of tenders from mr.gov.il to data/documents/. No model is called.
import { parseArgs } from 'node:util';
import { saveDocuments } from '../source/mr-gov-il/documents.ts';
import { MrGovIlSource } from '../source/mr-gov-il/source.ts';
import { PoliteFetcher } from '../source/polite-fetcher.ts';
import { DOCUMENTS_FOLDER, SITE_FOLDER } from './files.ts';

const { values, positionals } = parseArgs({
  // Part of a document name, such as חוברת. Without it, every document.
  options: { name: { type: 'string', default: '' } },
  allowPositionals: true,
});
if (positionals.length === 0) throw new Error('Name one or more publication numbers');

const fetcher = new PoliteFetcher({ cacheDir: SITE_FOLDER });
const source = new MrGovIlSource(fetcher);
try {
  for (const number of positionals) {
    const { title, documents } = await source.getTenderDetails(number);
    const wanted = documents.filter(({ name }) => name.includes(values.name));
    const result = await saveDocuments(fetcher, wanted, `${DOCUMENTS_FOLDER}/${number}`);
    console.log(JSON.stringify({ number, title, ...result }, null, 2));
    if (result.problems.length > 0) process.exitCode = 1;
  }
} finally {
  console.error(`Requests to mr.gov.il: ${fetcher.requests}`);
}
