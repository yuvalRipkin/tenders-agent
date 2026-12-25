/** Common threshold conditions, in the forms they are written in. */
const CONDITION = [
  // Prefixes such as ה or ב are allowed, but not a longer word: `ותק` is not in `מותקן`.
  /(?<![א-ת])[ושהבלכמ]{0,3}(?:ני?סיו(?:ן|נ[א-ת]+)|ותק|ערבו(?:ת|יות)|הסמכ(?:ה|ת|ות)|מחזור(?:י)? (?:ה?כספי|ה?שנתי|ה?עסקי|ה?הכנסות|של)|סיווג (?:ה?ביטחוני|ה?בטחוני|ה?קבלני))(?![א-ת])/,
  /\b(?:experience|turnover|guarantees?|certificat\w*|certified|clearance|ISO)\b/i,
];
/** Words that turn a mention into a demand. */
const DEMAND = [
  /(?<![א-ת])[ושהבלכמ]{0,2}(?:נדרש[א-ת]*|דרוש[א-ת]*|דרישה|דרישת|דורש[א-ת]*|חובה|חייב[א-ת]*|לפחות|מינימום|מינימלי[א-ת]*|יש ל(?:הגיש|הציג|הוכיח))(?![א-ת])/,
  /\b(?:requir\w*|must|at least|minimum|needs?|mandatory)\b/i,
  /\d+\s*(?:%|שנ(?:ים|ות|ה)|years?)/i,
];
const EXPLICIT = /תנאי ה?סף|threshold condition/i;

/**
 * True when a reason seems to state a condition for bidding. The model never sees the tender
 * documents, so it cannot know one. A mention alone is fine, such as a system that manages
 * guarantees. This looks for known words, so it can miss a condition that is worded another way.
 */
export function statesCondition(reason: string): boolean {
  const has = (patterns: readonly RegExp[]) => patterns.some((pattern) => pattern.test(reason));
  return EXPLICIT.test(reason) || (has(CONDITION) && has(DEMAND));
}
