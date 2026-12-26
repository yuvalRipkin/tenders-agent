import type { Tender } from '../tender/tender.ts';

type Named = Pick<Tender, 'publicationNumber' | 'title' | 'publisher'>;

const wordsOf = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A title of one or two words could be part of an ordinary sentence. */
const FEWEST_WORDS = 3;

/**
 * Finds the tenders whose whole title a person copied into a message, and writes their numbers instead. So a
 * model gets a number that it can use, and never the words that a publisher wrote. `alsoCalled` has more
 * titles of a tender, such as a translation. `copied` has the words that each number stands for.
 */
export function nameByNumber(
  message: string, tenders: readonly Named[], alsoCalled: ReadonlyMap<string, readonly string[]> = new Map(),
): { message: string; numbers: string[]; copied: Map<string, string> } {
  const titles = tenders
    .flatMap(({ publicationNumber, title }) => [title, ...(alsoCalled.get(publicationNumber) ?? [])].map((one) => ({ publicationNumber, words: wordsOf(one) })))
    .filter(({ words }) => words.length >= FEWEST_WORDS)
    // A long title can hold a short one.
    .sort((a, b) => b.words.length - a.words.length);
  const inMessage = new Set(wordsOf(message));
  const found: { at: number; number: string }[] = [];
  const copied = new Map<string, string>();
  let text = message;
  for (const { publicationNumber, words } of titles) {
    if (!words.every((word) => inMessage.has(word))) continue;
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${words.map(escaped).join('[^\\p{L}\\p{N}]+')}(?![\\p{L}\\p{N}])`, 'giu');
    text = text.replace(pattern, (title) => {
      copied.set(publicationNumber, title);
      return ` ${publicationNumber} `;
    });
  }
  const known = new Set(tenders.map(({ publicationNumber }) => publicationNumber));
  for (const { 0: number, index } of text.matchAll(/\d{5,}/g)) if (known.has(number)) found.push({ at: index, number });
  return { message: text.replace(/ {2,}/g, ' ').trim(), numbers: [...new Set(found.map(({ number }) => number))], copied };
}

/**
 * Puts the words of the person back into what will be saved. A project of the company can have the title of an
 * open tender, and its number says nothing there.
 */
export function withWords<T>(value: T, copied: ReadonlyMap<string, string>): T {
  if (typeof value === 'string') return [...copied].reduce<string>((text, [number, title]) => text.replaceAll(number, title), value) as T;
  if (Array.isArray(value)) return value.map((one: unknown) => withWords(one, copied)) as T;
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, withWords(one, copied)])) as T;
}

/** True when a sentence is about one of `tenders` and none of `others`, by the words that only their titles have. */
export function isOnlyAbout(sentence: string, tenders: readonly Named[], others: readonly Named[]): boolean {
  const own = (one: Named) => wordsOf(`${one.title} ${one.publisher}`).filter((word) => word.length > 2 && !SMALL_WORDS.has(word)).map(root);
  const said = wordsOf(sentence).map(root);
  const [these, those] = [tenders.flatMap(own), others.flatMap(own)];
  const names = (wanted: string[], shared: string[]) => wanted.some((one) => !shared.includes(one) && said.some((word) => isSame(word, one)));
  return names(these, those) && !names(those, these);
}

/** One spelling for words that are written in two ways, such as `ייעוץ` and `יעוץ`, without common endings. */
function root(word: string): string {
  const one = word.replace(/יי/g, 'י').replace(/וו/g, 'ו').replace(/[ךםןףץ]/g, (letter) => ({ 'ך': 'כ', 'ם': 'מ', 'ן': 'נ', 'ף': 'פ', 'ץ': 'צ' })[letter] ?? letter);
  return one.replace(/^(.{3,}?)(?:ימ|ות|יות|ית|ה|ת|י)$/u, '$1');
}
const isSame = (word: string, wanted: string) => {
  if (!/[א-ת]/.test(wanted)) return word === wanted;
  if (wanted.length < 3) return word === wanted;
  const at = word.indexOf(wanted);
  // Up to two joined letters before it, such as ב and ה.
  return at >= 0 && at <= 2 && /^[והבלמשכ]*$/.test(word.slice(0, at));
};

/** They say nothing about which tender is meant. */
const SMALL_WORDS = new Set(['של', 'את', 'על', 'עם', 'מכרז', 'המכרז', 'the', 'of', 'for', 'and', 'tender']);
/** Of the words of the person, how much must be in the title or the publisher. */
const ENOUGH = 0.6;
const MOST_ALIKE = 4;

/**
 * The tenders that a person describes in a few words, such as "the cyber tender of the welfare ministry". A
 * word that few tenders have counts more. Several, when they fit equally well, and none when nothing fits enough.
 */
export function findByWords(words: string, tenders: readonly Named[]): string[] {
  const wanted = [...new Set(wordsOf(words).filter((word) => !SMALL_WORDS.has(word)).map(root))].filter((word) => word.length > 1);
  // A Hebrew word of the person can also start with a joined letter, such as ה, that the title does not have.
  const formsOf = (word: string) => [word, ...[1, 2].map((n) => word.slice(n)).filter((rest, i) => rest.length >= 3 && /^[ושהבלמכ]+$/.test(word.slice(0, i + 1)))];
  if (wanted.length === 0 || tenders.length === 0) return [];
  const texts = tenders.map(({ publicationNumber, title, publisher }) => ({ publicationNumber, words: wordsOf(`${title} ${publisher}`).map(root) }));
  const has = (text: readonly string[], word: string) => formsOf(word).some((form) => text.some((one) => isSame(one, form)));
  const weights = new Map(wanted.map((word) => [word, Math.log(1 + tenders.length / (1 + texts.filter((t) => has(t.words, word)).length))]));
  const total = [...weights.values()].reduce((sum, w) => sum + w, 0);
  const scored = texts
    .map((text) => ({ number: text.publicationNumber, score: wanted.reduce((sum, word) => sum + (has(text.words, word) ? weights.get(word)! : 0), 0) / total }))
    .sort((a, b) => b.score - a.score);
  const best = scored[0]!.score;
  if (best < ENOUGH) return [];
  const alike = scored.filter(({ score }) => score >= best - 0.001).map(({ number }) => number);
  return alike.length <= MOST_ALIKE ? alike : [];
}
