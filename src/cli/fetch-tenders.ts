// Reads tenders from mr.gov.il and prints them as JSON. No model is called.
import { parseArgs } from 'node:util';
import { MrGovIlSource } from '../source/mr-gov-il/source.ts';
import { PoliteFetcher } from '../source/polite-fetcher.ts';

const { values } = parseArgs({
  options: {
    text: { type: 'string' },
    pages: { type: 'string', default: '1' },
    all: { type: 'boolean', default: false },
    detail: { type: 'string' },
  },
});

const fetcher = new PoliteFetcher({ cacheDir: 'data/mr-gov-il' });
const source = new MrGovIlSource(fetcher);
const result = values.detail
  ? await source.getTenderDetails(values.detail)
  : await source.searchTenders({
      ...(values.text ? { text: values.text } : {}),
      ...(values.all ? {} : { statuses: ['open', 'being_updated'] }),
      maxPages: Number(values.pages),
    });
console.log(JSON.stringify(result, null, 2));
console.error(`Requests to mr.gov.il: ${fetcher.requests}`);
