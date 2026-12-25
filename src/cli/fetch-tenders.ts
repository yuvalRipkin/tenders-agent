// Reads tenders from mr.gov.il and prints them as JSON. No model is called.
// With --profile it also applies the filter that runs before the model.
import { parseArgs } from 'node:util';
import { filterTenders } from '../tender/filter.ts';
import { loadProfile } from '../profile.ts';
import { MrGovIlSource } from '../source/mr-gov-il/source.ts';
import { PoliteFetcher } from '../source/polite-fetcher.ts';

const { values } = parseArgs({
  options: {
    text: { type: 'string' },
    pages: { type: 'string', default: '1' },
    all: { type: 'boolean', default: false },
    detail: { type: 'string' },
    profile: { type: 'string' },
  },
});

if (values.detail && values.profile) throw new Error('Use --detail or --profile, not both');
// Before any request, so that a mistake in the file costs nothing.
const profile = values.profile ? loadProfile(values.profile) : null;

const fetcher = new PoliteFetcher({ cacheDir: 'data/mr-gov-il' });
const source = new MrGovIlSource(fetcher);
async function read() {
  if (values.detail) return source.getTenderDetails(values.detail);
  const found = await source.searchTenders({
    ...(values.text ? { text: values.text } : {}),
    ...(values.all ? {} : { statuses: ['open', 'being_updated'] }),
    maxPages: Number(values.pages),
  });
  if (!profile) return found;
  const { kept, removed } = filterTenders(found.tenders, {
    now: new Date(),
    exclusions: profile.exclusions,
    decided: new Set(),
  });
  return { ...found, tenders: kept, removed };
}

const result = await read();
console.log(JSON.stringify(result, null, 2));
if ('failure' in result && result.failure) process.exitCode = 1;
console.error(`Requests to mr.gov.il: ${fetcher.requests}`);
