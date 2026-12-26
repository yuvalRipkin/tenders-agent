// What code checks in the words of a model, whatever the model was told. See "Conversation" in SECURITY.md.

/** Marks of program code. A sentence about a tender or a company holds none of them. */
const CODE = [
  /```|=>|<\/?[a-z][^>]*>|[{}]/i,
  /\b[a-z][\w.]*\(\s*(?:["'“”`\w][^)]*)?\)\s*(?:;|:|$)/im,
  /\b[a-z][\w.]*\(\s*["'“”`]/i,
  /\b(?:def|function|const|let|var) \w+\s*[=(]/i,
  /\bselect\b.+\bfrom\b.+(?:\bwhere\b|;)/i,
];
export const looksLikeCode = (text: string): boolean => CODE.some((mark) => mark.test(text));

const MAX_ANSWER = 600;
/** Such as `tender_numbers`: the names in our own questions to a model are written like this. */
const FIELD_NAME = /\b[a-z]+_[a-z_]+\b/i;
/** True for one to three sentences about tenders. Anything else is left out, and the tenders are shown without it. */
export const isShortAnswer = (text: string): boolean => [...text].length <= MAX_ANSWER && !looksLikeCode(text) && !FIELD_NAME.test(text);

/** The most letters that a model may add to the details in words of its own. */
const MOST_OWN_WORDS = 150;

const wordsOf = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * True when the words that `after` adds can come from what the person wrote. A change of the details may
 * reword a message or translate it, but a short message that becomes a long text was a request to write one.
 */
export function isFromMessage(after: string, before: string, written: string): boolean {
  const known = new Set(wordsOf(`${before} ${written}`));
  const added = wordsOf(after).filter((word) => !known.has(word)).join('').length;
  return added <= Math.max(MOST_OWN_WORDS, 2 * written.length);
}
