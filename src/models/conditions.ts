/** Matches the Hebrew words as whole words. Prefixes such as ה or ב are allowed before them. */
const words = (...patterns: string[]) => new RegExp(`(?<![א-ת])[ושהבלכמ]{0,3}(?:${patterns.join('|')})(?![א-ת])`);

/** Common threshold conditions, in the forms they are written in. */
const CONDITION = [
  words(
    'ני?סיו(?:ן|נ[א-ת]+)',
    'ותק',
    // Work that deals with guarantees asks for none: "להנפקת ערבות".
    '(?<!(?<![א-ת])ל(?:הנפקת|ניהול|בדיקת|גביית|מעקב אחר(?:י)?) (?:ה)?)ערבו(?:ת|יות)',
    'הסמכ(?:ה|ת|ות)',
    'מחזור(?:י)? (?:ה?כספי|ה?שנתי|ה?עסקי|ה?הכנסות|של)',
    'סיווג (?:ה?ביטחוני|ה?בטחוני|ה?קבלני)',
    // A licence alone may be the goods being bought, such as software licences.
    'רי?שיו(?:ן|נות) (?:ה?קבל[א-ת]+|ה?עסק|עיסוק|מקצועי)',
    'קבל(?:ן|נים) (?:ה?רשו(?:ם|מים)|ה?מוסמ[א-ת]+)',
    '(?:רשו(?:ם|מה|מים)|רישום) ב?(?:פנקס|מרשם|רשם)',
  ),
  /\b(?:experience|turnover|guarantees?|certificat\w*|certified|clearance|ISO|licen[sc]ed)\b/i,
];
/** Words that turn a mention into a demand. */
const DEMAND = [
  words(
    'נדרש[א-ת]*', 'דרוש[א-ת]*', 'דרישה', 'דרישת', 'דורש[א-ת]*', 'חובה', 'חייב[א-ת]*', 'לפחות',
    'מינימום', 'מינימלי[א-ת]*', 'צריכ(?:ה|ים|ות)', 'צריך', 'מותנ[א-ת]+', 'על המציע(?:ים)?',
    '(?:יש|נדרש) ל(?:הגיש|הציג|הוכיח|החזיק|צרף|היות|עמוד)',
  ),
  /\b(?:requir\w*|must|at least|minimum|needs?|mandatory)\b/i,
  /\d+\s*(?:%|שנ(?:ים|ות|ה)|years?)/i,
];
/** Enough without another word. */
const NAMED = /תנאי ה?סף|threshold condition/i;
const HOLDING = [
  // Holding a document is only ever said of a bidder: "יש להחזיק ברישיון", "רק לבעלי היתר".
  words('(?:החזיק|מחזיק(?:ה|ים|ות)?|בעל(?:ת|י|ות)?) ב?ה?(?:רי?שיו(?:ן|נות)|היתר(?:ים)?|תעוד(?:ה|ת|ות)|הסמכ(?:ה|ת|ות)|סיווג)'),
];

/**
 * True when a reason seems to state a condition for bidding. The model never sees the tender
 * documents, so it cannot know one. A mention alone is fine, such as a system that manages
 * guarantees. This looks for known words, so it can miss a condition that is worded another way.
 */
export function statesCondition(reason: string): boolean {
  return NAMED.test(reason) || demands(reason);
}

const has = (text: string, patterns: readonly RegExp[]) => patterns.some((pattern) => pattern.test(text));

/** Like `statesCondition`, but the words "threshold condition" alone are fine, such as in "the threshold conditions are not known". */
export const demands = (text: string) => has(text, HOLDING) || (has(text, CONDITION) && has(text, DEMAND));
