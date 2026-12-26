import { demands } from '../models/conditions.ts';

const DAY = /(?<!\d)(\d{1,2})[./](\d{1,2})(?:[./](\d{4}|\d{2}))?(?!\d|[.,]\d)/g;
const ISO_DAY = /(\d{4})-(\d{2})-(\d{2})/g;
const NUMBER = /\d[\d,]*(?:\.\d+)?/g;
const TOMORROW = /(?<![א-ת])[ושבלמ]{0,2}מחר(?![א-ת])|\btomorrow\b/i;
const valueOf = (text: string) => Number(text.replace(/,/g, ''));
export const sentencesOf = (text: string) => text.split(/(?<=[.!?])\s+/).filter(Boolean);

/** Every way in which a number of the facts may be written, such as 3.6 for 3,600,000. */
function known(facts: string): { numbers: Set<string>; days: Set<string> } {
  const numbers = new Set<string>();
  const days = new Set<string>();
  const addDay = (d: string, m: string, y: string) => {
    days.add(`${+d}/${+m}`).add(`${+d}/${+m}/${+y % 100}`);
    for (const part of [d, y]) numbers.add(String(+part));
  };
  for (const [, y = '', m = '', d = ''] of facts.matchAll(ISO_DAY)) addDay(d, m, y);
  for (const [, d = '', m = '', y] of facts.matchAll(DAY)) if (y) addDay(d, m, y);
  for (const [text] of facts.matchAll(NUMBER)) {
    const value = valueOf(text);
    numbers.add(String(value));
    for (const unit of [1_000, 1_000_000, 1_000_000_000]) {
      if (value < unit) continue;
      for (const digits of [0, 1, 2]) {
        const short = Number((value / unit).toFixed(digits));
        // 3.6 million is not 4 million.
        if (Math.abs(short * unit - value) <= value * 0.03) numbers.add(String(short));
      }
    }
  }
  return { numbers, days };
}

/**
 * Leaves out each sentence of a model that has a number or a day which is not in the facts that it got. So it
 * cannot invent a threshold, a sum or a date, and the rest of the answer stays. It checks digits only: words
 * such as "five years" pass. `mayDemand` says whether a sentence with a condition for bidding can be based on
 * documents that were read.
 */
export function onlyGrounded(text: string, facts: string, { isTomorrow, mayDemand }: { isTomorrow: boolean; mayDemand: (sentence: string) => boolean }): string {
  const { numbers, days } = known(facts);
  return sentencesOf(text).filter((sentence) => {
    let isKnown = isTomorrow || !TOMORROW.test(sentence);
    const rest = sentence.replace(DAY, (whole, d: string, m: string, y?: string) => {
      // "2.9" is a sum when the facts have it, and else it must be a day of the facts.
      if (y || !numbers.has(String(valueOf(whole)))) isKnown &&= days.has(y ? `${+d}/${+m}/${+y % 100}` : `${+d}/${+m}`);
      return ' ';
    });
    for (const [number] of rest.matchAll(NUMBER)) isKnown &&= numbers.has(String(valueOf(number)));
    return isKnown && (!demands(sentence) || mayDemand(sentence));
  }).join(' ');
}
