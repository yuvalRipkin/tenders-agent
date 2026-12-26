// The talk about the company in the demo. It understands only its own two example messages.
import { plain } from './plain.ts';
import type { AgentReply, Company, Text } from './types.ts';

const NEWS: Text = {
  en: 'We hired two QA testers with three years of experience, got ISO 27001, and built a booking site for a private clinic for 400,000 shekels',
  he: 'גייסנו שני בודקי תוכנה עם שלוש שנות ניסיון, קיבלנו תקן ISO 27001, ובנינו אתר לזימון תורים למרפאה פרטית ב-400,000 שקל',
};
const YEARS: Text = { en: 'From 2025 to 2026', he: 'מ-2025 עד 2026' };
const CLINIC: Text = { en: 'Private clinic', he: 'מרפאה פרטית' };

export const updateStart: AgentReply = {
  text: { en: 'What has changed? You can write everything in one message.', he: 'מה השתנה? אפשר לכתוב הכול בהודעה אחת.' },
  changes: [],
  suggestion: NEWS,
};

/** Such as "update my company". A question about what changed in a tender is not one. */
export const isUpdate = (message: string) =>
  /\b(update|change|edit)\b.*\b(my|our)\b.*\b(company|details)\b/i.test(message) || /(עדכן|עדכני|לשנות|שנה|שני) .*(החברה|פרטי)/.test(message);

const UP_TO_DATE: Text = { en: 'Your company details are up to date.', he: 'פרטי החברה שלך מעודכנים.' };
const TESTERS: Text = { en: 'QA testers', he: 'בודקי תוכנה' };
const ISO = 'ISO 27001';

// The person can change the facts in the form at any time, so each answer looks at what is there now.
const TURNS: { message: Text; answer: (company: Company) => AgentReply }[] = [
  {
    message: NEWS,
    answer: (now) => {
      const changes: AgentReply['changes'] = [];
      const company = { ...now };
      if (!now.staff.some(({ role }) => role === TESTERS)) {
        company.staff = [...now.staff, { role: TESTERS, count: '2', detail: { en: 'Three years each', he: 'שלוש שנים לכל אחד' } }];
        changes.push({ part: 'staff', text: { en: 'Added 2 QA testers, three years each', he: 'נוספו 2 בודקי תוכנה, שלוש שנים לכל אחד' } });
      }
      if (!now.certificates.includes(ISO)) {
        company.certificates = [now.certificates, ISO].filter(Boolean).join(', ');
        changes.push({ part: 'certificates', text: { en: `Added ${ISO}`, he: `נוסף ${ISO}` } });
      }
      const clinic = now.projects.find(({ customer }) => customer === CLINIC);
      if (!clinic) {
        company.projects = [...now.projects, { customer: CLINIC, what: { en: 'Booking site', he: 'אתר לזימון תורים' }, years: '', nis: '400,000' }];
        changes.push({ part: 'projects', text: { en: 'Added a project for a private clinic, booking site, 400,000 shekels', he: 'נוסף פרויקט למרפאה פרטית, אתר לזימון תורים, 400,000 ש״ח' } });
      }
      if (clinic?.years) return { text: UP_TO_DATE, changes, company, done: true };
      return { text: { en: 'In which years was the clinic project?', he: 'באילו שנים היה הפרויקט של המרפאה?' }, changes, company, suggestion: YEARS };
    },
  },
  {
    message: YEARS,
    answer: (now) => {
      if (!now.projects.some(({ customer }) => customer === CLINIC)) {
        return { text: { en: 'The clinic project is not in your company details any more, so nothing changed.', he: 'הפרויקט של המרפאה כבר לא מופיע בפרטי החברה, ולכן שום דבר לא השתנה.' }, changes: [], done: true };
      }
      return {
        text: UP_TO_DATE,
        changes: [{ part: 'projects', text: { en: 'Private clinic, 2025 to 2026', he: 'מרפאה פרטית, 2025 עד 2026' } }],
        company: { ...now, projects: now.projects.map((one) => (one.customer === CLINIC ? { ...one, years: { en: '2025 to 2026', he: '2025 עד 2026' } } : one)) },
        done: true,
      };
    },
  },
];

export function reply(message: string, turn: number, company: Company): AgentReply | null {
  const next = TURNS[turn];
  return next && [next.message.en, next.message.he].some((one) => plain(one) === plain(message)) ? next.answer(company) : null;
}
