/**
 * Words of common threshold conditions. A Hebrew word also matches after prefixes such as ה or ב,
 * but not inside a longer word: `ותק` is not in `מותקן`, nor `ערבות` in `התערבות`.
 */
const CONDITIONS = [
  /(?<![א-ת])[ושהבלכמ]{0,3}(ניסיון|נסיון|ותק|ערבות|ערבויות|הסמכה|הסמכת|תנאי ה?סף|מחזור (?:כספי|שנתי|עסקי|הכנסות)|סיווג (?:ביטחוני|בטחוני|קבלני))(?![א-ת])/g,
  /\b(experience|turnover|guarantees?|certificat\w*|certified|clearance|ISO)\b/gi,
];

/**
 * Drops the sentences that mention a condition which `source`, the text the model was shown, does
 * not mention. The tender documents are never shown, so such a condition was made up.
 */
export function dropConditions(reason: string, source: string): { text: string; dropped: string[] } {
  const known = source.toLowerCase();
  const kept: string[] = [];
  const dropped: string[] = [];
  for (const sentence of reason.split(/(?<=[.!?;])\s+|\n+/)) {
    const words = CONDITIONS.flatMap((pattern) => [...sentence.matchAll(pattern)].map((m) => m[1] ?? ''));
    (words.every((word) => known.includes(word.toLowerCase())) ? kept : dropped).push(sentence);
  }
  return { text: kept.join(' ').trim(), dropped };
}
