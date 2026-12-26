// What code checks in the words of a model, whatever the model was told. See "Conversation" in SECURITY.md.

/** Marks of program code. A sentence about a tender or a company holds none of them. */
const CODE = [
  /```|=>|<\/?[a-z][^>]*>|[{}]/i,
  // A call that is given a text, or that ends like a statement.
  /\b[a-z][\w.]*\(\s*["'`“”]/i,
  /\b[a-z][\w.]*\([^()]*\)\s*(?:;|:\s*$)/im,
  /\b(?:print|printf|echo|console\.\w+)\s*\(/i,
  /\bfor \w+ in \w+\(|\bdef \w+\s*\(|\b(?:function|const|let|var) \w+\s*[=(]/i,
  /\bselect (?:\*|[\w.]+(?:, ?[\w.]+)*) from \w+\s*(?:;|$|where \w+\s*[=<>])/i,
];
export const looksLikeCode = (text: string): boolean => CODE.some((mark) => mark.test(text));

const MAX_ANSWER = 600;
/** Such as `tender_numbers`: the names in our own questions to a model are written like this. */
const FIELD_NAME = /\b[a-z]+_[a-z_]+\b/i;
/** True for a few sentences about tenders. Anything else is left out, and the tenders are shown without it. */
export const isShortAnswer = (text: string, most = MAX_ANSWER): boolean => [...text].length <= most && !looksLikeCode(text) && !FIELD_NAME.test(text);

/** The most letters that a model may add to the details in words of its own. */
const MOST_OWN_WORDS = 150;

const wordsOf = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const isMostlyHebrew = (text: string) => (text.match(/[א-ת]/g)?.length ?? 0) > (text.match(/[a-z]/gi)?.length ?? 0);

export interface NewDetails {
  /** The texts of the details before and after the change, one for each part. */
  before: readonly string[];
  after: readonly string[];
  /** Words that the person wrote or accepted earlier. They count as known, and allow no longer text. */
  known: readonly string[];
  message: string;
}

/**
 * True when what a change adds can come from the message. It may reword or translate it, or translate what
 * is written now. A short message that becomes a long text was a request to write one.
 */
export function isFromMessage({ before, after, known, message }: NewDetails): boolean {
  const added = after.filter((text) => !before.includes(text));
  if (added.some(looksLikeCode)) return false;
  const old = before.filter((text) => !after.includes(text)).join('\n');
  const knownWords = new Set(wordsOf([...before, ...known, message].join('\n')));
  const ownWords = wordsOf(added.join('\n')).filter((word) => !knownWords.has(word)).join('').length;
  const translated = old && isMostlyHebrew(old) !== isMostlyHebrew(added.join('\n')) ? 2 * old.length : 0;
  return ownWords <= Math.max(MOST_OWN_WORDS, 2 * message.length, translated);
}
