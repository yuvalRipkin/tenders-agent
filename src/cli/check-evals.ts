// The free level of the quality evals: shows the last saved result of each area against its target, or scores
// the saved answers of an earlier run again. It asks no model and nothing outside this machine.
//
//   pnpm evals:check                                    the last result of every area
//   pnpm evals:check --strict                           fails when a measure is under its target
//   pnpm evals:check --run data/eval-runs/<time>        scores the answers of that run again, after a change to a check or a case
//   --documents data/documents                          with --run: also looks for every quote on its page
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { type Area, AREAS, listCases } from '../eval/cases.ts';
import type { QuoteCheck } from '../eval/checks.ts';
import { quoteIsThere, readTenderPages } from '../eval/pages.ts';
import { type Answers, isUnder, joinTries, readResult, renderArea, scoreArea, tendersOf } from '../eval/suite.ts';
import { errorText } from '../log.ts';

const { values } = parseArgs({ options: { run: { type: 'string' }, documents: { type: 'string' }, strict: { type: 'boolean', default: false } } });
const areas = Object.keys(AREAS) as Area[];
const last = readResult();
let under = 0;

if (values.run) {
  const pages = new Map<string, QuoteCheck>();
  for (const area of areas) {
    const file = path.join(values.run, `${area}.json`);
    if (!existsSync(file)) continue;
    const { tries } = JSON.parse(readFileSync(file, 'utf8')) as { tries: Answers[Area][] };
    if (tries.length === 0) {
      console.log(`## ${area}\n\nThis run stopped before its first answer.\n`);
      continue;
    }
    for (const tender of values.documents ? tries.flatMap((answers) => tendersOf(area, answers)) : []) {
      if (pages.has(tender)) continue;
      try {
        const documents = await readTenderPages(values.documents!, tender);
        pages.set(tender, (source) => quoteIsThere(documents, source));
      } catch (error) {
        console.error(`The pages of ${tender} could not be read, so its quotes are not checked: ${errorText(error)}`);
      }
    }
    const result = joinTries(tries.map((answers) => scoreArea(area, answers, (tender) => pages.get(tender) ?? null)), 0, 0);
    console.log(`${renderArea(area, result, last.areas[area])}\n`);
    under += result.measures.filter(isUnder).length;
  }
} else {
  for (const area of areas) {
    const result = last.areas[area];
    if (!result) {
      console.log(`## ${area}\n\nNot measured yet: ${listCases(area).length} cases wait for \`pnpm paid:evals ${area}\`.\n`);
      continue;
    }
    console.log(`Measured ${result.at} with ${result.models.join(', ')}.\n${renderArea(area, result, undefined)}\n`);
    under += result.measures.filter(isUnder).length;
  }
}
if (under > 0) {
  console.error(`${under} measures are under their target.`);
  if (values.strict) process.exitCode = 1;
}
