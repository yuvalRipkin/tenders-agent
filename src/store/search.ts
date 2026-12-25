/** Final letters are written differently at the end of a word, so `יועץ` and `יועצים` share `יועצ`. */
const FINAL_LETTERS: Readonly<Record<string, string>> = { 'ך': 'כ', 'ם': 'מ', 'ן': 'נ', 'ף': 'פ', 'ץ': 'צ' };

const words = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const plainLetters = (word: string): string => word.replace(/[ךםןףץ]/g, (letter) => FINAL_LETTERS[letter] ?? letter);

/** Drops a common ending, so that `מערכות` also finds `מערכת`. Short words stay whole. */
function stem(word: string): string {
  return plainLetters(word.replace(/^(.{3,}?)(?:ים|ות|יות|ית|ה|ת|י)$/u, '$1'));
}

/** The word, and the word without a joined `ו`, `ל` or `ב`. The other prefixes start too many words. */
function variants(word: string): string[] {
  const rest = [word.replace(/^ו/, ''), word.replace(/^ו?[לב]/, '')].filter((w) => w.length >= 4);
  return [...new Set([word, ...rest])];
}

/**
 * True when every word of the query is in the title. Hebrew joins short words to the next one and
 * changes endings, so a Hebrew word also matches with up to three of those letters before it, and
 * with any ending. It finds a little too much on purpose: a model rejects the rest once, but never
 * sees a tender that was not found.
 */
export function titleMatches(title: string, query: string): boolean {
  const titleWords = words(title).map(plainLetters);
  const wanted = words(query);
  return (
    wanted.length > 0 &&
    wanted.every((word) => {
      if (!/[א-ת]/.test(word)) return titleWords.includes(word);
      const pattern = new RegExp(`^[והבלמשכ]{0,3}(?:${variants(word).map(stem).join('|')})`, 'u');
      return titleWords.some((t) => pattern.test(t));
    })
  );
}
