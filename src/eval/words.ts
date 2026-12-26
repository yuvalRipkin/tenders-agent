// Compares words of a document, a case and an answer by code, so that spacing, punctuation and the final
// forms of Hebrew letters do not decide.
import type { Terms } from './cases.ts';

const FINAL: Record<string, string> = { ך: 'כ', ם: 'מ', ן: 'נ', ף: 'פ', ץ: 'צ' };

/** Only letters and digits, in one form. `1,500,000 ש"ח` becomes `1500000שח`. */
export function letters(text: string): string {
  return text.toLowerCase().replace(/[ךםןףץ]/g, (letter) => FINAL[letter]!).replace(/[^0-9a-zא-ת]/g, '');
}

const isDigit = (character: string | undefined) => character !== undefined && character >= '0' && character <= '9';

/** Stands between two numbers that the text wrote apart, so that they stay two numbers. */
const APART = '\0';

/**
 * `letters`, with the numbers kept whole: `1,500,000` is one number, and `30.6.2025` and `2021-2023` are
 * numbers that stand next to each other.
 */
function lettersAndNumbers(text: string): string {
  return text
    .toLowerCase()
    .replace(/[ךםןףץ]/g, (letter) => FINAL[letter]!)
    .replace(/(?<=\d),(?=\d{3}(?!\d))/g, '')
    .replace(/(?<=\d)[^0-9a-zא-ת]+(?=\d)/g, APART)
    .replace(/[^0-9a-zא-ת\0]/g, '');
}

/** `found` is already `lettersAndNumbers`. A number counts only as a whole number: `500,000` is not in `1,500,000`. */
function holdsLetters(found: string, words: string): boolean {
  const wanted = lettersAndNumbers(words);
  if (wanted.length === 0) return false;
  for (let at = found.indexOf(wanted); at >= 0; at = found.indexOf(wanted, at + 1)) {
    const cutsNumber = (isDigit(wanted[0]) && isDigit(found[at - 1])) || (isDigit(wanted.at(-1)) && isDigit(found[at + wanted.length]));
    if (!cutsNumber) return true;
  }
  return false;
}

/** True when the words stand in the text, whatever is between their letters. For a quote, not for a single number. */
export function holds(textToSearch: string, words: string): boolean {
  const wanted = letters(words);
  return wanted.length > 0 && letters(textToSearch).includes(wanted);
}

/** True when the text holds every term. For a term with several spellings, one is enough. */
export function hasTerms(textToSearch: string, terms: Terms): boolean {
  const found = lettersAndNumbers(textToSearch);
  return terms.every((term) => (typeof term === 'string' ? [term] : term).some((way) => holdsLetters(found, way)));
}
