// Shows what the agent knows about the business, and what a change does to it. Written by code, so that
// what the person accepts is what is saved.
import type { Company } from '../company.ts';
import { formatIsraelTime } from '../israel-time.ts';
import type { MissingPart } from '../models/company-edits.ts';
import type { Profile } from '../profile.ts';
import type { Change, Details, SavedChange } from '../store/chat.ts';
import { plain } from '../text.ts';
import type { Language } from './text.ts';

interface Texts {
  proposal: string;
  excludes: (count: number) => string;
  judgesAgain: string;
  confirm: string;
  goal: string;
  description: string;
  before: string;
  after: string;
  exclusions: string;
  exclusionsAdded: string;
  exclusionsRemoved: string;
  company: string;
  added: string;
  removed: string;
  founded: (year: number) => string;
  turnover: (year: number, nis: string) => string;
  staff: (role: string, count: number) => string;
  certificate: (name: string) => string;
  project: (customer: string, type: string, years: string, nis: string | null) => string;
  today: string;
  details: string;
  noFacts: string;
  whatChanged: string;
  missing: Record<MissingPart['part'], (about: string) => string>;
  notYet: string;
  changes: string;
  noChanges: string;
  change: (number: number, at: string) => string;
  howToUndo: (number: number) => string;
}

const TEXTS: Record<Language, Texts> = {
  he: {
    proposal: 'השינוי שאני מציע',
    excludes: (count) => `הביטויים החדשים מוציאים ${count} מהמכרזים הפתוחים כעת.`,
    judgesAgain: 'בהרצה הבאה אבדוק שוב גם מכרזים שנדחו, בתוך התקציב הרגיל של הרצה.',
    confirm: 'לשמור את השינוי? שום דבר לא נשמר בלי אישור. אפשר לענות כן או לא, או לכתוב מה לתקן.',
    goal: 'מה לחפש', description: 'על העסק', before: 'עכשיו', after: 'אחרי השינוי',
    exclusions: 'מכרזים שלא נבדקים אם הביטוי מופיע בכותרת',
    exclusionsAdded: 'מכרזים שלא ייבדקו אם הביטוי מופיע בכותרת, תוספת',
    exclusionsRemoved: 'ביטויים שכבר לא יוציאו מכרזים',
    company: 'פרטי החברה, לבדיקת תנאים של מכרז', added: 'נוסף', removed: 'הוסר',
    founded: (year) => `שנת הקמה: ${year}`,
    turnover: (year, nis) => `מחזור ב-${year}: ${nis} ש״ח`,
    staff: (role, count) => `צוות: ${count} ${role}`,
    certificate: (name) => `תעודה: ${name}`,
    project: (customer, type, years, nis) => `פרויקט: ${customer} (${type}), ${years}${nis === null ? '' : `, ${nis} ש״ח`}`,
    today: 'היום',
    details: 'מה שכתוב אצלי',
    noFacts: 'עוד לא כתוב כאן דבר.',
    whatChanged: 'אפשר לכתוב לי מה להוסיף או לשנות, גם הכול בהודעה אחת.',
    missing: {
      turnover_year: (about) => `באיזו שנה היה המחזור של ${about} ש״ח?`,
      staff_count: (about) => `כמה ${about} יש בחברה?`,
      project_customer: (about) => `מי הלקוח בפרויקט הזה: ${about}?`,
      project_customer_type: (about) => `איזה סוג לקוח זה: ${about}? למשל משרד ממשלתי, רשות מקומית או חברה פרטית.`,
      project_work: (about) => `מה עשיתם בפרויקט עבור ${about}?`,
      project_years: (about) => `באילו שנים היה הפרויקט: ${about}?`,
      project_end: (about) => `באיזו שנה הסתיים הפרויקט: ${about}? או שהוא עוד נמשך?`,
    },
    notYet: 'חסר לי עוד פרט, ולכן זה עדיין לא בשינוי:',
    changes: 'השינויים שנשמרו', noChanges: 'עוד לא נשמרו שינויים, ולכן אין מה לבטל.',
    change: (number, at) => `שינוי ${number}, ${at}`,
    howToUndo: (number) => `כדי לחזור למה שהיה לפני שינוי, אפשר לכתוב למשל: תחזיר את שינוי ${number}. זה מחזיר גם את מה ששונה אחריו באותו חלק.`,
  },
  en: {
    proposal: 'The change I propose',
    excludes: (count) => `The new phrases leave out ${count} of the tenders that are open now.`,
    judgesAgain: 'The next run will judge rejected tenders again, within the normal budget of a run.',
    confirm: 'Save the change? Nothing is saved without your approval. You can answer yes or no, or write what to correct.',
    goal: 'What to look for', description: 'About the business', before: 'Now', after: 'After the change',
    exclusions: 'Never look at a tender whose title contains',
    exclusionsAdded: 'Never look at a tender whose title contains, added',
    exclusionsRemoved: 'Phrases that no longer leave a tender out',
    company: 'Company facts, for checking the conditions of a tender', added: 'Added', removed: 'Removed',
    founded: (year) => `Founded in ${year}`,
    turnover: (year, nis) => `Turnover in ${year}: ${nis} NIS`,
    staff: (role, count) => `Staff: ${count} ${role}`,
    certificate: (name) => `Certificate: ${name}`,
    project: (customer, type, years, nis) => `Project: ${customer} (${type}), ${years}${nis === null ? '' : `, ${nis} NIS`}`,
    today: 'today',
    details: 'What I know',
    noFacts: 'Nothing is written here yet.',
    whatChanged: 'You can write what to add or change, also everything in one message.',
    missing: {
      turnover_year: (about) => `In which year was the turnover of ${about} NIS?`,
      staff_count: (about) => `How many ${about} does the company have?`,
      project_customer: (about) => `Who was the customer of this project: ${about}?`,
      project_customer_type: (about) => `What kind of customer is ${about}? For example a government ministry, a local authority or a private company.`,
      project_work: (about) => `What did you do in the project for ${about}?`,
      project_years: (about) => `In which years was the project: ${about}?`,
      project_end: (about) => `In which year did the project end: ${about}? Or does it still go on?`,
    },
    notYet: 'One more detail is missing, so this is not in the change yet:',
    changes: 'The saved changes', noChanges: 'No change was saved yet, so there is nothing to undo.',
    change: (number, at) => `Change ${number}, ${at}`,
    howToUndo: (number) => `To go back to what was there before a change, write for example: undo change ${number}. It also takes back what was changed after it in the same part.`,
  },
};

const money = (nis: number) => nis.toLocaleString('en-US', { maximumFractionDigits: 0 });

/** One line for each fact. */
function factLines({ foundedYear, turnover, staff, certificates, projects, other }: Company, language: Language): string[] {
  const t = TEXTS[language];
  return [
    ...(foundedYear === null ? [] : [t.founded(foundedYear)]),
    ...turnover.map(({ year, nis }) => t.turnover(year, money(nis))),
    ...staff.map(({ role, count, detail }) => t.staff(plain(role), count) + (detail ? `, ${plain(detail)}` : '')),
    ...certificates.map((name) => t.certificate(plain(name))),
    ...projects.map(({ customer, customerType, fromYear, toYear, nis, description }) => {
      const years = toYear === fromYear ? `${fromYear}` : `${fromYear} - ${toYear ?? t.today}`;
      return `${t.project(plain(customer), plain(customerType), years, nis === null ? null : money(nis))}: ${plain(description)}`;
    }),
    ...other.map(plain),
  ];
}

const listed = (title: string, lines: readonly string[]) => [`### ${title}`, ...lines.map((line) => `- ${line}`)].join('\n');

/** Every difference between the two sides. */
export function renderDifferences({ before, after }: Change, language: Language): string[] {
  const t = TEXTS[language];
  const blocks: string[] = [];
  if (before.profile && after.profile) {
    const [old, now] = [before.profile, after.profile];
    for (const field of ['goal', 'description'] as const) {
      if (old[field] !== now[field]) blocks.push(listed(t[field], [`${t.before}: ${plain(old[field])}`, `${t.after}: ${plain(now[field])}`]));
    }
    const added = now.exclusions.filter((e) => !old.exclusions.includes(e));
    const removed = old.exclusions.filter((e) => !now.exclusions.includes(e));
    if (added.length > 0) blocks.push(listed(t.exclusionsAdded, added.map(plain)));
    if (removed.length > 0) blocks.push(listed(t.exclusionsRemoved, removed.map(plain)));
  }
  if (before.company && after.company) {
    const [old, now] = [factLines(before.company, language), factLines(after.company, language)];
    const lines = [
      ...old.filter((line) => !now.includes(line)).map((line) => `${t.removed}: ${line}`),
      ...now.filter((line) => !old.includes(line)).map((line) => `${t.added}: ${line}`),
    ];
    if (lines.length > 0) blocks.push(listed(t.company, lines));
  }
  return blocks;
}

/** `nowExcluded` counts the open tenders that the new exclusions leave out. */
export function renderProposal(change: Change, nowExcluded: number, language: Language): string {
  const t = TEXTS[language];
  const { before: { profile: old }, after: { profile: now } } = change;
  const addsExclusions = now?.exclusions.some((e) => !old?.exclusions.includes(e));
  return [
    `## ${t.proposal}`,
    ...renderDifferences(change, language),
    ...(addsExclusions ? [t.excludes(nowExcluded)] : []),
    ...(now?.goal !== old?.goal || now?.description !== old?.description ? [t.judgesAgain] : []),
    t.confirm,
  ].join('\n\n');
}

/** Asks for each part that is missing. The questions are fixed, and only their subject comes from a model. */
export function renderMissing(missing: readonly MissingPart[], language: Language): string {
  const t = TEXTS[language];
  return [t.notYet, ...missing.map(({ part, about }) => `- ${t.missing[part](plain(about))}`)].join('\n');
}

const profileBlocks = ({ goal, description, exclusions }: Profile, language: Language) => {
  const t = TEXTS[language];
  return [listed(t.goal, [plain(goal)]), listed(t.description, [plain(description)]), ...(exclusions.length > 0 ? [listed(t.exclusions, exclusions.map(plain))] : [])];
};

export function renderDetails({ profile, company }: Details, language: Language): string {
  const t = TEXTS[language];
  const facts = factLines(company, language);
  return [`## ${t.details}`, ...profileBlocks(profile, language), listed(t.company, facts.length > 0 ? facts : [t.noFacts]), t.whatChanged].join('\n\n');
}

export function renderChanges(changes: readonly SavedChange[], language: Language): string {
  const t = TEXTS[language];
  const last = changes.at(-1);
  if (!last) return t.noChanges;
  return [
    `## ${t.changes}`,
    ...changes.flatMap((change) => [
      `**${t.change(change.number, formatIsraelTime(change.savedAt, language))}**`,
      ...renderDifferences(change, language),
    ]),
    t.howToUndo(last.number),
  ].join('\n\n');
}
