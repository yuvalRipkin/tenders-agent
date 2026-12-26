// Downloads the documents of tenders from mr.gov.il to data/documents/. No model is called.
import { parseArgs } from 'node:util';
import { errorText } from '../log.ts';
import { saveDocuments } from '../source/mr-gov-il/documents.ts';
import { MrGovIlSource } from '../source/mr-gov-il/source.ts';
import { isSourceFailure, PoliteFetcher } from '../source/polite-fetcher.ts';
import { DOCUMENTS_FOLDER, SITE_FOLDER } from './files.ts';

const { values, positionals } = parseArgs({
  // Part of a document name, such as חוברת. Without it, every document.
  options: { name: { type: 'string', default: '' } },
  allowPositionals: true,
});
if (positionals.length === 0 || !positionals.every((number) => /^\d+$/.test(number))) throw new Error('Name one or more publication numbers');

const fetcher = new PoliteFetcher({ cacheDir: SITE_FOLDER });
const source = new MrGovIlSource(fetcher);
try {
  for (const number of positionals) {
    const details = await source.getTenderDetails(number).catch((error: unknown) => {
      if (isSourceFailure(error)) throw error;
      // Such as a tender that was removed. The next one can still be read.
      console.log(JSON.stringify({ number, problems: [errorText(error)] }, null, 2));
      process.exitCode = 1;
      return null;
    });
    if (!details) continue;
    const { title, documents } = details;
    const wanted = documents.filter(({ name }) => name.includes(values.name));
    const result = await saveDocuments(fetcher, wanted, `${DOCUMENTS_FOLDER}/${number}`);
    // A document whose line on the page could not be read is missing from `documents`.
    const problems = [...details.problems, ...result.problems];
    console.log(JSON.stringify({ number, title, saved: result.saved, problems }, null, 2));
    if (problems.length > 0) process.exitCode = 1;
  }
} finally {
  console.error(`Requests to mr.gov.il: ${fetcher.requests}`);
}
