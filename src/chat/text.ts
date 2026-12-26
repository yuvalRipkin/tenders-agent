import { formatIsraelTime } from '../israel-time.ts';
import type { SavedMatch } from '../store/matches.ts';
import type { SyncRecord } from '../store/tenders.ts';
import { mayBeOpen } from '../tender/filter.ts';
import type { Tender } from '../tender/tender.ts';
import { plain, shorten } from '../text.ts';

export type Language = 'he' | 'en';

/** The agent answers in the language of the message. */
export const languageOf = (message: string): Language => (/[א-ת]/.test(message) || !/[a-z]/i.test(message) ? 'he' : 'en');

const list = (titles: readonly { title: string; number: string }[]) =>
  titles.map(({ title, number }) => `- ${plain(title)} (${number})`).join('\n');

type Named = readonly { title: string; number: string }[];

interface Status {
  open: number;
  /** Found suitable, and still open. */
  suitable: number;
  notSuitable: number;
  lastRun: { at: string; isCompleted: boolean } | null;
}

interface Texts {
  help: string;
  /** Instead of an answer, and beside the answer to the rest of the message. */
  otherSubject: string;
  otherPart: string;
  askBack: Record<'meaning' | 'which_tender' | 'what_to_change', string>;
  status: (now: Status) => string;
  onlyText: string;
  tooLong: (most: number) => string;
  interrupted: string;
  failed: string;
  questionLimit: string;
  dayLimit: string;
  noData: string;
  noConditions: string;
  noDates: string;
  nonePicked: string;
  found: (all: number, shown: number) => string;
  rest: (all: number, shown: number) => string;
  noRest: string;
  trimmed: (looked: number, all: number) => string;
  notRead: (titles: readonly string[]) => string;
  notFound: (words: readonly string[]) => string;
  whatTriageFound: string;
  noAdvice: string;
  alreadyTriaged: string;
  whichTriage: string;
  oneTriage: string;
  reminders: string;
  closesAt: (title: string, at: string) => string;
  unknownNumbers: (numbers: readonly string[]) => string;
  opinion: (relevant: boolean, title: string) => string;
  opinionUse: string;
  whichTender: string;
  whichOfThese: (found: Named) => string;
  noChange: string;
  invalidProfile: string;
  invalidCompany: string;
  notFromMessage: string;
  /** When a saved change starts to count, and how to take it back. */
  countsForProfile: string;
  countsForCompany: string;
  canUndo: string;
  answered: Record<'saved' | 'declined' | 'answered_before' | 'outdated', string>;
  publisher: string;
  deadline: string;
  noDeadline: string;
  notOpen: string;
  fit: (score: number) => string;
  assessment: string;
  official: string;
  lastRead: (at: string) => string;
  incomplete: string;
}

export const TEXTS: Record<Language, Texts> = {
  he: {
    help: 'אפשר לכתוב לי בחופשיות, בעברית או באנגלית. למשל: אילו מכרזי סייבר נסגרים החודש, מכרז מסוים לא רלוונטי ולמה, מה לשנות בחיפוש, אם אפשר להגיש למכרז מסוים, מה חסר ואילו ניירות להכין, איזה משני מכרזים עדיף, או מה חדש בחברה: עובדים, מחזור, תעודות ופרויקטים. אפשר גם לבקש לראות מה כתוב אצלי, ולבטל שינוי. אני עונה מתוך העותק של המכרזים ששמור אצלי, ומשנה פרטים רק אחרי אישור.',
    otherSubject: 'בזה אני לא יכול לעזור. אני עונה רק על מכרזים, על פרטי החברה והחיפוש, ועל השימוש בי.',
    otherPart: 'בחלק האחר של ההודעה אני לא יכול לעזור. אני עונה רק על מכרזים, על פרטי החברה והחיפוש, ועל השימוש בי.',
    askBack: {
      meaning: 'לא הבנתי למה הכוונה. אפשר לכתוב את זה אחרת?',
      which_tender: 'לא הבנתי על איזה מכרז מדובר. אפשר לכתוב את מספר הפרסום שלו.',
      what_to_change: 'מה לשנות? אפשר לשנות את מה שאני מחפש או את פרטי החברה.',
    },
    status: ({ open, suitable, notSuitable, lastRun }) => [
      `יש אצלי ${open} מכרזים שעוד אפשר להגיש אליהם הצעה, ומתוכם מצאתי ${suitable} שמתאימים לעסק. עד היום פסלתי ${notSuitable}.`,
      lastRun ? `בדקתי מכרזים בפעם האחרונה ב-${lastRun.at}.${lastRun.isCompleted ? '' : ' הבדיקה הזו לא הושלמה.'}` : 'עוד לא בדקתי מכרזים לעסק הזה.',
    ].join(' '),
    onlyText: 'אני קורא רק טקסט שנכתב כאן, ולא קבצים, תמונות או הודעות שהועברו.',
    tooLong: (most) => `ההודעה ארוכה מדי. אפשר עד ${most} תווים.`,
    interrupted: 'נעצרתי לפני שסיימתי לענות. אפשר לשלוח את ההודעה שוב.',
    failed: 'לא הצלחתי לענות הפעם. אפשר לנסות שוב.',
    questionLimit: 'השאלה הזו עלולה לעלות יותר מהמותר לשאלה אחת. אפשר לנסות לצמצם אותה, למשל לפי מועד הגשה.',
    dayLimit: 'הגעתי למגבלת ההוצאה היומית על שיחה. אפשר להמשיך מחר.',
    noData: 'עוד לא נקראו מכרזים מהאתר, ולכן אין לי ממה לענות.',
    noConditions: 'על תנאים להגשה אני עונה רק מתוך המסמכים של מכרז מסוים, אחרי טריאז. אפשר לשאול אותי על אחד מהם.',
    noDates: 'השמטתי את הניסוח של המודל, כי היה בו תאריך או מועד. מועדים כאן מגיעים רק מהנתונים השמורים.',
    nonePicked: 'לא מצאתי מכרז שמור שעונה על השאלה הזו.',
    found: (all, shown) => (all > shown ? `נמצאו ${all} מכרזים. אלה ${shown} הראשונים, ואפשר לבקש את השאר:` : all === 1 ? 'נמצא מכרז אחד:' : `נמצאו ${all} מכרזים:`),
    rest: (all, shown) => (all > shown ? `עוד ${shown} מתוך ${all} שנשארו, ואפשר לבקש את השאר:` : 'אלה המכרזים שנשארו:'),
    noRest: 'הצגתי כבר את כל הרשימה האחרונה.',
    trimmed: (looked, all) => `בדקתי רק את ${looked} המכרזים שמועד ההגשה שלהם הקרוב ביותר, מתוך ${all}.`,
    notRead: (titles) => `${titles.length === 0 ? 'המסמכים עוד לא נקראו' : `המסמכים של ${titles.map((title) => `"${plain(shorten(title, 60))}"`).join(', ')} עוד לא נקראו`}, ולכן התנאים, הניירות והסיכונים לא ידועים. אפשר לבקש: תריץ עליו טריאז.`,
    notFound: (words) => `לא מצאתי מכרז אחד ברור לפי: ${words.map((one) => `"${plain(shorten(one, 60))}"`).join(', ')}. אפשר לכתוב עוד מילים מהכותרת, או את מספר הפרסום.`,
    whatTriageFound: 'מה הטריאז מצא, והאם אנחנו יכולים להגיש?',
    noAdvice: 'אין לי תשובה שאפשר לבסס על הנתונים השמורים. הנה מה שכתוב:',
    alreadyTriaged: 'המסמכים של המכרז הזה כבר נקראו, אז אין צורך להריץ שוב.',
    whichTriage: 'על איזה מכרז להריץ טריאז? אפשר לכתוב כמה מילים מהשם שלו או את מספר הפרסום.',
    oneTriage: 'אפשר להריץ טריאז על מכרז אחד בכל פעם. על איזה מהם להתחיל?',
    reminders: 'תזכורות נשלחות מעצמן בטלגרם, שבוע לפני מועד ההגשה ושוב יומיים לפניו, על מכרזים מדוח שאישרת. אי אפשר לקבוע מכאן תזכורת ביום אחר.',
    closesAt: (title, at) => `המועד האחרון להגשה ב"${plain(shorten(title, 90))}": ${at}.`,
    unknownNumbers: (numbers) => `אין אצלי מכרז עם המספר ${numbers.join(', ')}.`,
    opinion: (relevant, title) => `נשמר כ${relevant ? 'רלוונטי' : 'לא רלוונטי'}: ${plain(title)}.`,
    opinionUse: 'אתחשב בזה כשאבדוק מכרזים חדשים.',
    whichTender: 'לא הבנתי על איזה מכרז מדובר, ולכן לא שמרתי את המשוב. אפשר לכתוב את מספר הפרסום שלו.',
    whichOfThese: (found) => `כמה מכרזים מתאימים לתיאור, ולכן לא שמרתי את המשוב. על איזה מהם מדובר?\n${list(found)}`,
    noChange: 'זה כבר כתוב כך, ולכן אין מה לשנות.',
    invalidProfile: 'לא הצלחתי לנסח פרופיל תקין מהבקשה. אפשר לנסח אותה אחרת או לקצר.',
    invalidCompany: 'משהו בפרטים האלה לא ייתכן, למשל שנה שעוד לא הגיעה, או שהם ארוכים מדי. אפשר לכתוב אותם שוב.',
    notFromMessage: 'אני שומר רק פרטים שכתבת לי, ולא קוד או טקסט שאני ממציא. אפשר לכתוב את הפרטים עצמם.',
    countsForProfile: 'החיפוש ישתמש בו מההרצה הבאה.',
    countsForCompany: 'כרטיס המכרז הבא יבדוק מולו.',
    canUndo: 'כדי לחזור למה שהיה, אפשר לכתוב: תחזיר את השינוי האחרון.',
    answered: {
      saved: 'השינוי נשמר.',
      declined: 'הכול נשאר כמו שהיה.',
      answered_before: 'כבר נענה.',
      outdated: 'משהו השתנה מאז ההצעה הזו, ולכן לא שמרתי אותה. אפשר לבקש את השינוי שוב.',
    },
    publisher: 'מפרסם', deadline: 'מועד אחרון להגשה', noDeadline: 'לא צוין',
    notOpen: 'לא פתוח עכשיו להגשה, לפי הנתונים השמורים',
    fit: (score) => `התאמה: ${score} מתוך 100`,
    assessment: 'הערכת המודל, לא מתוך מסמכי המכרז', official: 'לעמוד הרשמי',
    lastRead: (at) => `המכרזים נקראו מהאתר ב-${at}.`,
    incomplete: 'הקריאה האחרונה מהאתר לא הושלמה, וייתכן שחסרים מכרזים או עדכונים.',
  },
  en: {
    help: 'Write to me freely, in Hebrew or English. For example: which cyber tenders close this month, that a tender is not relevant and why, whether you can bid on a tender, what is missing and which papers to prepare, which of two tenders is better, what to change in the search, or what is new in the company: staff, turnover, certificates and projects. You can also ask to see what I know, and undo a change. I answer from my saved copy of the tenders, and I change details only after you approve it.',
    otherSubject: 'I cannot help with that. I answer only about tenders, the details of your company and search, and how to use me.',
    otherPart: 'I cannot help with the other part of the message. I answer only about tenders, the details of your company and search, and how to use me.',
    askBack: {
      meaning: 'I did not understand what you mean. Can you write it in another way?',
      which_tender: 'I could not tell which tender you mean. You can write its publication number.',
      what_to_change: 'What should I change? It can be what I look for or the details of your company.',
    },
    status: ({ open, suitable, notSuitable, lastRun }) => [
      `I have ${open} tenders that are still open for bids, and ${suitable} of them fit the business. Until today I ruled out ${notSuitable}.`,
      lastRun ? `I last checked tenders on ${lastRun.at}, Israel time.${lastRun.isCompleted ? '' : ' That check was not completed.'}` : 'I have not checked tenders for this business yet.',
    ].join(' '),
    onlyText: 'I read only text that is written here, and not files, pictures or forwarded messages.',
    tooLong: (most) => `The message is too long. The most is ${most} characters.`,
    interrupted: 'I was stopped before I could answer. You can send the message again.',
    failed: 'I could not answer this time. You can try again.',
    questionLimit: 'This question could cost more than one question may. You can try to narrow it, for example by deadline.',
    dayLimit: 'I reached the daily spending limit for conversation. We can go on tomorrow.',
    noData: 'No tenders were read from the site yet, so I have nothing to answer from.',
    noConditions: 'I answer about conditions for bidding only from the documents of a certain tender, after a triage. You can ask me about one of them.',
    noDates: 'I left out the wording of the model, because it had a date or a time in it. Here these come only from the saved data.',
    nonePicked: 'I found no saved tender that answers this question.',
    found: (all, shown) => (all > shown ? `Found ${all} tenders. These are the first ${shown}, and you can ask for the rest:` : all === 1 ? 'Found one tender:' : `Found ${all} tenders:`),
    rest: (all, shown) => (all > shown ? `The next ${shown} of the ${all} that were left, and you can ask for the rest:` : 'These are the ones that were left:'),
    noRest: 'I already showed all of the last list.',
    trimmed: (looked, all) => `I looked only at the ${looked} tenders with the nearest deadline, out of ${all}.`,
    notRead: (titles) => `The documents${titles.length === 0 ? '' : ` of ${titles.map((title) => `"${plain(shorten(title, 60))}"`).join(', ')}`} were not read yet, so the conditions, papers and risks are not known. You can ask: run a triage on it.`,
    notFound: (words) => `I found no single tender that clearly fits: ${words.map((one) => `"${plain(shorten(one, 60))}"`).join(', ')}. You can write more words of the title, or the publication number.`,
    whatTriageFound: 'What did the triage find, and can we bid?',
    noAdvice: 'I have no answer that the saved data supports. This is what it says:',
    alreadyTriaged: 'The documents of this tender were read already, so there is no need to run it again.',
    whichTriage: 'Which tender should the triage read? You can write a few words of its name, or its publication number.',
    oneTriage: 'A triage reads one tender at a time. Which one should be first?',
    reminders: 'Reminders come by themselves in Telegram, a week before the deadline and again two days before it, for tenders of a report that you approved. A reminder on another day cannot be set from here.',
    closesAt: (title, at) => `The deadline of "${plain(shorten(title, 90))}": ${at}.`,
    unknownNumbers: (numbers) => `I have no tender with the number ${numbers.join(', ')}.`,
    opinion: (relevant, title) => `Saved as ${relevant ? 'relevant' : 'not relevant'}: ${plain(title)}.`,
    opinionUse: 'I will take it into account when I judge new tenders.',
    whichTender: 'I could not tell which tender you mean, so I did not save the feedback. You can write its publication number.',
    whichOfThese: (found) => `Several tenders fit that description, so I did not save the feedback. Which one do you mean?\n${list(found)}`,
    noChange: 'This is what is already written, so there is nothing to change.',
    invalidProfile: 'I could not turn the request into a valid profile. You can word it differently or make it shorter.',
    invalidCompany: 'Something in these details is not possible, such as a year that has not come yet, or they are too long. You can write them again.',
    notFromMessage: 'I save only details that you wrote, and no code or text that I make up. You can write the details themselves.',
    countsForProfile: 'The search uses it from the next run.',
    countsForCompany: 'The next tender card checks against it.',
    canUndo: 'To go back, write: undo the last change.',
    answered: {
      saved: 'The change is saved.',
      declined: 'Everything stays as it was.',
      answered_before: 'This was answered before.',
      outdated: 'Something has changed since this proposal, so I did not save it. You can ask for the change again.',
    },
    publisher: 'Publisher', deadline: 'Deadline', noDeadline: 'not given',
    notOpen: 'Not open for bids now, by the saved data',
    fit: (score) => `Fit: ${score} out of 100`,
    assessment: 'Assessment of the model, not from the tender documents', official: 'Official page',
    lastRead: (at) => `The tenders were read from the site on ${at}, Israel time.`,
    incomplete: 'The last reading of the site was not completed, so tenders or updates may be missing.',
  },
};

/** One tender of an answer. Every fact comes from the database, and only the assessment from a model. */
export function renderTender(tender: Tender, position: number, match: SavedMatch | undefined, now: Date, language: Language): string {
  const t = TEXTS[language];
  return [
    `### ${position}. ${plain(tender.title)}`,
    `- ${t.publisher}: ${plain(tender.publisher)}`,
    `- ${t.deadline}: ${tender.deadline ? formatIsraelTime(tender.deadline, language) : t.noDeadline}`,
    ...(mayBeOpen(tender, now) ? [] : [`- ${t.notOpen}`]),
    ...(match && match.verdict !== 'reject' ? [`- ${t.fit(match.score)}`, `- ${t.assessment}: ${plain(match.reason)}`] : []),
    `- [${t.official}](${tender.url})`,
  ].join('\n');
}

export function renderFreshness(sync: SyncRecord, language: Language): string {
  const t = TEXTS[language];
  const isWhole = !sync.error && sync.metrics?.complete;
  return [...(isWhole ? [] : [t.incomplete]), t.lastRead(formatIsraelTime(sync.startedAt, language))].join('\n');
}
