import { isBeforeDeadline, isBiddable } from '../tender/filter.ts';
import type { Profile } from '../profile.ts';
import type { Tender } from '../tender/tender.ts';
import type { SavedMatch, SyncRecord } from '../store/store.ts';
import { plain } from '../text.ts';

export type Language = 'he' | 'en';

/** The agent answers in the language of the message. */
export const languageOf = (message: string): Language => (/[א-ת]/.test(message) || !/[a-z]/i.test(message) ? 'he' : 'en');

const time = (locale: string) =>
  new Intl.DateTimeFormat(locale, {
    timeZone: 'Asia/Jerusalem', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
const TIME = { he: time('he-IL'), en: time('en-GB') };
export const formatTime = (iso: string, language: Language) => TIME[language].format(new Date(iso));

const list = (titles: readonly { title: string; number: string }[]) =>
  titles.map(({ title, number }) => `- ${plain(title)} (${number})`).join('\n');

type Named = readonly { title: string; number: string }[];

interface Texts {
  help: string;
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
  unknownNumbers: (numbers: readonly string[]) => string;
  opinion: (relevant: boolean, title: string) => string;
  opinionUse: string;
  whichTender: string;
  whichOfThese: (found: Named) => string;
  noChange: string;
  invalidProfile: string;
  proposal: string;
  excludes: (count: number) => string;
  judgesAgain: string;
  confirm: string;
  goal: string;
  description: string;
  before: string;
  after: string;
  exclusionsAdded: string;
  exclusionsRemoved: string;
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
    help: 'אפשר לכתוב לי בחופשיות, בעברית או באנגלית. למשל: אילו מכרזי סייבר נסגרים החודש, מכרז מסוים לא רלוונטי ולמה, או מה לשנות בפרופיל של העסק. אני עונה מתוך העותק של המכרזים ששמור אצלי, ומשנה את הפרופיל רק אחרי אישור.',
    onlyText: 'אני קורא רק טקסט שנכתב כאן, ולא קבצים, תמונות או הודעות שהועברו.',
    tooLong: (most) => `ההודעה ארוכה מדי. אפשר עד ${most} תווים.`,
    interrupted: 'נעצרתי לפני שסיימתי לענות. אפשר לשלוח את ההודעה שוב.',
    failed: 'לא הצלחתי לענות הפעם. אפשר לנסות שוב.',
    questionLimit: 'השאלה הזו עלולה לעלות יותר מהמותר לשאלה אחת. אפשר לנסות לצמצם אותה, למשל לפי מועד הגשה.',
    dayLimit: 'הגעתי למגבלת ההוצאה היומית על שיחה. אפשר להמשיך מחר.',
    noData: 'עוד לא נקראו מכרזים מהאתר, ולכן אין לי ממה לענות.',
    noConditions: 'אני לא קורא את מסמכי המכרז, ולכן לא אומר דבר על תנאים להגשה. הם נמצאים במסמכים שבעמוד הרשמי.',
    noDates: 'השמטתי את הניסוח של המודל, כי היה בו תאריך או מועד. מועדים כאן מגיעים רק מהנתונים השמורים.',
    nonePicked: 'לא נבחר אף מכרז כתשובה לשאלה הזו.',
    found: (all, shown) => (all > shown ? `נמצאו ${all} מכרזים. אלה ${shown} הראשונים, ואפשר לבקש את השאר:` : all === 1 ? 'נמצא מכרז אחד:' : `נמצאו ${all} מכרזים:`),
    rest: (all, shown) => (all > shown ? `עוד ${shown} מתוך ${all} שנשארו, ואפשר לבקש את השאר:` : 'אלה המכרזים שנשארו:'),
    noRest: 'הצגתי כבר את כל הרשימה האחרונה.',
    trimmed: (looked, all) => `בדקתי רק את ${looked} המכרזים שמועד ההגשה שלהם הקרוב ביותר, מתוך ${all}.`,
    unknownNumbers: (numbers) => `אין אצלי מכרז עם המספר ${numbers.join(', ')}.`,
    opinion: (relevant, title) => `נשמר כ${relevant ? 'רלוונטי' : 'לא רלוונטי'}: ${plain(title)}.`,
    opinionUse: 'אתחשב בזה כשאבדוק מכרזים חדשים.',
    whichTender: 'לא הבנתי על איזה מכרז מדובר, ולכן לא שמרתי את המשוב. אפשר לכתוב את מספר הפרסום שלו.',
    whichOfThese: (found) => `כמה מכרזים מתאימים לתיאור, ולכן לא שמרתי את המשוב. על איזה מהם מדובר?\n${list(found)}`,
    noChange: 'הפרופיל כבר כתוב כך, ולכן אין מה לשנות.',
    invalidProfile: 'לא הצלחתי לנסח פרופיל תקין מהבקשה. אפשר לנסח אותה אחרת או לקצר.',
    proposal: 'השינוי שאני מציע בפרופיל',
    excludes: (count) => `הביטויים החדשים מוציאים ${count} מהמכרזים הפתוחים כעת.`,
    judgesAgain: 'בהרצה הבאה אבדוק שוב גם מכרזים שנדחו, בתוך התקציב הרגיל של הרצה.',
    confirm: 'לשמור את השינוי? שום דבר לא נשמר בלי אישור. אפשר לענות כן או לא, או לכתוב מה לתקן.',
    goal: 'מה לחפש', description: 'על העסק', before: 'עכשיו', after: 'אחרי השינוי',
    exclusionsAdded: 'מכרזים שלא ייבדקו אם הביטוי מופיע בכותרת, תוספת',
    exclusionsRemoved: 'ביטויים שכבר לא יוציאו מכרזים',
    answered: {
      saved: 'השינוי נשמר, והוא יחול מההרצה הבאה.',
      declined: 'הפרופיל נשאר כמו שהיה.',
      answered_before: 'כבר נענה.',
      outdated: 'הפרופיל השתנה מאז ההצעה הזו, ולכן לא שמרתי אותה. אפשר לבקש את השינוי שוב.',
    },
    publisher: 'מפרסם', deadline: 'מועד אחרון להגשה', noDeadline: 'לא צוין',
    notOpen: 'לא פתוח עכשיו להגשה, לפי הנתונים השמורים',
    fit: (score) => `התאמה: ${score} מתוך 100`,
    assessment: 'הערכת המודל, לא מתוך מסמכי המכרז', official: 'לעמוד הרשמי',
    lastRead: (at) => `המכרזים נקראו מהאתר ב-${at}.`,
    incomplete: 'הקריאה האחרונה מהאתר לא הושלמה, וייתכן שחסרים מכרזים או עדכונים.',
  },
  en: {
    help: 'Write to me freely, in Hebrew or English. For example: which cyber tenders close this month, that a tender is not relevant and why, or what to change in the profile of the business. I answer from my saved copy of the tenders, and I change the profile only after you approve it.',
    onlyText: 'I read only text that is written here, and not files, pictures or forwarded messages.',
    tooLong: (most) => `The message is too long. The most is ${most} characters.`,
    interrupted: 'I was stopped before I could answer. You can send the message again.',
    failed: 'I could not answer this time. You can try again.',
    questionLimit: 'This question could cost more than one question may. You can try to narrow it, for example by deadline.',
    dayLimit: 'I reached the daily spending limit for conversation. We can go on tomorrow.',
    noData: 'No tenders were read from the site yet, so I have nothing to answer from.',
    noConditions: 'I do not read the tender documents, so I say nothing about conditions for bidding. They are in the documents on the official page.',
    noDates: 'I left out the wording of the model, because it had a date or a time in it. Here these come only from the saved data.',
    nonePicked: 'No tender was picked as an answer to this question.',
    found: (all, shown) => (all > shown ? `Found ${all} tenders. These are the first ${shown}, and you can ask for the rest:` : all === 1 ? 'Found one tender:' : `Found ${all} tenders:`),
    rest: (all, shown) => (all > shown ? `The next ${shown} of the ${all} that were left, and you can ask for the rest:` : 'These are the ones that were left:'),
    noRest: 'I already showed all of the last list.',
    trimmed: (looked, all) => `I looked only at the ${looked} tenders with the nearest deadline, out of ${all}.`,
    unknownNumbers: (numbers) => `I have no tender with the number ${numbers.join(', ')}.`,
    opinion: (relevant, title) => `Saved as ${relevant ? 'relevant' : 'not relevant'}: ${plain(title)}.`,
    opinionUse: 'I will take it into account when I judge new tenders.',
    whichTender: 'I could not tell which tender you mean, so I did not save the feedback. You can write its publication number.',
    whichOfThese: (found) => `Several tenders fit that description, so I did not save the feedback. Which one do you mean?\n${list(found)}`,
    noChange: 'The profile already says that, so there is nothing to change.',
    invalidProfile: 'I could not turn the request into a valid profile. You can word it differently or make it shorter.',
    proposal: 'The change I propose to the profile',
    excludes: (count) => `The new phrases leave out ${count} of the tenders that are open now.`,
    judgesAgain: 'The next run will judge rejected tenders again, within the normal budget of a run.',
    confirm: 'Save the change? Nothing is saved without your approval. You can answer yes or no, or write what to correct.',
    goal: 'What to look for', description: 'About the business', before: 'Now', after: 'After the change',
    exclusionsAdded: 'Never look at a tender whose title contains, added',
    exclusionsRemoved: 'Phrases that no longer leave a tender out',
    answered: {
      saved: 'The change is saved, and counts from the next run.',
      declined: 'The profile stays as it was.',
      answered_before: 'This was answered before.',
      outdated: 'The profile has changed since this proposal, so I did not save it. You can ask for the change again.',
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
    `- ${t.deadline}: ${tender.deadline ? formatTime(tender.deadline, language) : t.noDeadline}`,
    ...(isBiddable(tender) && (tender.deadline === null || isBeforeDeadline(tender, now)) ? [] : [`- ${t.notOpen}`]),
    ...(match ? [`- ${t.fit(match.score)}`, `- ${t.assessment}: ${plain(match.reason)}`] : []),
    `- [${t.official}](${tender.url})`,
  ].join('\n');
}

export function renderFreshness(sync: SyncRecord, language: Language): string {
  const t = TEXTS[language];
  const isWhole = !sync.error && sync.metrics?.complete;
  return [...(isWhole ? [] : [t.incomplete]), t.lastRead(formatTime(sync.startedAt, language))].join('\n');
}

/** Every difference between the two, so that what the person accepts is what is saved. */
export function renderProposal(before: Profile, after: Profile, nowExcluded: number, language: Language): string {
  const t = TEXTS[language];
  const blocks = [`## ${t.proposal}`];
  for (const field of ['goal', 'description'] as const) {
    if (before[field] === after[field]) continue;
    blocks.push(`### ${t[field]}\n- ${t.before}: ${plain(before[field])}\n- ${t.after}: ${plain(after[field])}`);
  }
  const added = after.exclusions.filter((e) => !before.exclusions.includes(e));
  const removed = before.exclusions.filter((e) => !after.exclusions.includes(e));
  if (added.length > 0) blocks.push([`### ${t.exclusionsAdded}`, ...added.map((e) => `- ${plain(e)}`), t.excludes(nowExcluded)].join('\n'));
  if (removed.length > 0) blocks.push([`### ${t.exclusionsRemoved}`, ...removed.map((e) => `- ${plain(e)}`)].join('\n'));
  if (before.goal !== after.goal || before.description !== after.description) blocks.push(t.judgesAgain);
  return [...blocks, t.confirm].join('\n\n');
}
