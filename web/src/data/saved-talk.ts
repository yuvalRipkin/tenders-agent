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

export const isUpdate = (message: string) => /updat|chang|עדכ|לשנות/i.test(message) && /compan|detail|חבר|פרטי/i.test(message);

const TURNS: { message: Text; answer: (company: Company) => AgentReply }[] = [
  {
    message: NEWS,
    answer: (company) => ({
      text: { en: 'In which years was the clinic project?', he: 'באילו שנים היה הפרויקט של המרפאה?' },
      changes: [
        { part: 'staff', text: { en: 'Added 2 QA testers, three years each', he: 'נוספו 2 בודקי תוכנה, שלוש שנים לכל אחד' } },
        { part: 'certificates', text: { en: 'Added ISO 27001', he: 'נוסף ISO 27001' } },
        { part: 'projects', text: { en: 'Added a project for a private clinic, booking site, 400,000 shekels', he: 'נוסף פרויקט למרפאה פרטית, אתר לזימון תורים, 400,000 ש״ח' } },
      ],
      company: {
        ...company,
        staff: [...company.staff, { role: { en: 'QA testers', he: 'בודקי תוכנה' }, count: '2', detail: { en: 'Three years each', he: 'שלוש שנים לכל אחד' } }],
        certificates: [company.certificates, 'ISO 27001'].filter(Boolean).join(', '),
        projects: [...company.projects, { customer: CLINIC, what: { en: 'Booking site', he: 'אתר לזימון תורים' }, years: '', nis: '400,000' }],
      },
      suggestion: YEARS,
    }),
  },
  {
    message: YEARS,
    answer: (company) => ({
      text: { en: 'Your company details are up to date.', he: 'פרטי החברה שלך מעודכנים.' },
      changes: [{ part: 'projects', text: { en: 'Private clinic, 2025 to 2026', he: 'מרפאה פרטית, 2025 עד 2026' } }],
      company: {
        ...company,
        projects: company.projects.map((one, index, all) => (index === all.length - 1 ? { ...one, years: { en: '2025 to 2026', he: '2025 עד 2026' } } : one)),
      },
      done: true,
    }),
  },
];

export function reply(message: string, turn: number, company: Company): AgentReply | null {
  const next = TURNS[turn];
  return next && [next.message.en, next.message.he].some((one) => plain(one) === plain(message)) ? next.answer(company) : null;
}
