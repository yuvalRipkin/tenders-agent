// Asks the model to judge the saved test pages, for one profile. PAID, but only two calls. It does
// not contact mr.gov.il, so it can check a key, a new model or a new prompt at any hour.
//
//   pnpm paid:sample --profile profiles/software.json
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { filterTenders } from '../graph/filter.ts';
import { createAgentModels } from '../models/agent-models.ts';
import { modelFromEnvironment } from '../models/provider.ts';
import { loadProfile } from '../profile.ts';
import { parseDetailPage, parseSearchPage } from '../source/mr-gov-il/parse.ts';

const PAGES = 'tests/fixtures/mr-gov-il';
/** When the pages were saved, so that their tenders still count as open. */
const SAVED_AT = new Date('2026-12-25T11:09:39Z');

const { values } = parseArgs({
  options: { profile: { type: 'string', default: 'profiles/software.json' } },
});
const profile = loadProfile(values.profile);
const models = createAgentModels(modelFromEnvironment());

const { kept } = filterTenders(
  parseSearchPage(readFileSync(`${PAGES}/search-page-1.html`, 'utf8')).tenders,
  { now: SAVED_AT, exclusions: profile.exclusions, decided: new Set() },
);
const evaluated = await models.evaluate(profile, kept);
if (evaluated.problem) console.error(`evaluate: ${evaluated.problem}`);
for (const tender of kept) {
  const judgment = evaluated.value.find((j) => j.publicationNumber === tender.publicationNumber);
  console.log(tender.title);
  console.log(judgment ? `  ${judgment.verdict} ${judgment.score}: ${judgment.reason}` : '  no answer');
}

const details = parseDetailPage(readFileSync(`${PAGES}/detail-4000620575.html`, 'utf8'));
const investigated = await models.investigate(profile, details);
if (investigated.problem) console.error(`investigate: ${investigated.problem}`);
const closer = investigated.value;
console.log(`\nCloser look: ${details.title}`);
console.log(closer ? `  ${closer.verdict} ${closer.score}: ${closer.reason}` : '  no answer');

console.error(`Cost: $${(evaluated.costUsd + investigated.costUsd).toFixed(4)}`);
