// Compares the model judge of reasons with the judgments of a person, to see whether it can be trusted.
// PAID: it asks the strong model once for every reason that a person judged.
//
//   pnpm paid:judge --max-cost 0.09
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { hardLimit } from '../eval/accuracy.ts';
import { agreement, judgeReason, MIN_AGREEMENT, MIN_JUDGMENTS, ReasonsSchema } from '../eval/judge.ts';
import { modelFromEnvironment } from '../models/provider.ts';
import { parseDollars } from './settings.ts';

const { values } = parseArgs({
  options: { 'max-cost': { type: 'string', default: '0.09' }, reasons: { type: 'string', default: 'eval-cases/judge/reasons.json' } },
});
const maxCostUsd = parseDollars(values['max-cost'], '--max-cost');
const reasons = ReasonsSchema.parse(JSON.parse(readFileSync(values.reasons, 'utf8')));
const judged = reasons.flatMap((reason) => (reason.person === null ? [] : [{ ...reason, person: reason.person }]));
if (judged.length === 0) throw new Error(`No reason in ${values.reasons} has the judgment of a person yet. Nothing was paid.`);

let spent = 0;
const ask = modelFromEnvironment(process.env, undefined, undefined, hardLimit(maxCostUsd, () => spent));
const pairs: { person: boolean; judge: boolean | null }[] = [];
const said = (isTrue: boolean) => (isTrue ? 'true' : 'not true');
try {
  for (const reason of judged) {
    const { isTrue, why, costUsd } = await judgeReason(ask, reason);
    spent += costUsd;
    pairs.push({ person: reason.person, judge: isTrue });
    if (isTrue !== reason.person) {
      console.log(`- ${reason.id}: the person says ${said(reason.person)}, the judge ${isTrue === null ? 'gave no answer' : `says ${said(isTrue)}`}. ${why}`);
    }
  }
} finally {
  const { compared, agreed, trusted } = agreement(pairs);
  const verdict = trusted ? 'It can be used.' : `It is not used: it needs ${MIN_JUDGMENTS} judgments and ${MIN_AGREEMENT * 100}% agreement.`;
  console.log(`The judge agreed with ${agreed} of ${compared} judgments. ${verdict}`);
  console.error(`Cost: $${spent.toFixed(4)}`);
}
