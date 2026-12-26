import type { ChatReply, Company, Reply, Text, Words } from './types.ts';
import type { Language } from '../route.ts';
import type { TenderSource } from './source.ts';

/** The company facts as the agent keeps them. The same as in `src/company.ts`, without the id. */
interface Facts {
  foundedYear: number | null;
  turnover: { year: number; nis: number }[];
  staff: { role: string; count: number; detail: string | null }[];
  certificates: string[];
  projects: { customer: string; customerType: string; fromYear: number; toYear: number | null; nis: number | null; description: string }[];
  other: string[];
}

/** How the approvals of the form are written for the agent. */
const APPROVALS: Record<keyof Company['approvals'], { yes: Text; no: Text }> = {
  registered: { yes: { en: 'Registered in Israel', he: 'רשומה בישראל' }, no: { en: 'Not registered in Israel', he: 'לא רשומה בישראל' } },
  books: { yes: { en: 'Has a valid bookkeeping certificate', he: 'יש אישור ניהול פנקסים בתוקף' }, no: { en: 'Has no valid bookkeeping certificate', he: 'אין אישור ניהול פנקסים בתוקף' } },
  clearance: { yes: { en: 'Has a security clearance', he: 'יש סיווג ביטחוני' }, no: { en: 'Has no security clearance', he: 'אין סיווג ביטחוני' } },
};
const KEYS = Object.keys(APPROVALS) as (keyof Company['approvals'])[];

/** Null when it is no number. */
const numberOf = (text: string) => (/\d/.test(text) ? Number(text.replace(/[^\d.]/g, '')) : null);

function yearsOf(text: string): { fromYear: number; toYear: number | null } {
  const years = (text.match(/(?:19|20)\d\d/g) ?? []).map(Number);
  const isOngoing = years.length === 1 && !/^\d{4}$/.test(text);
  return { fromYear: Math.min(...years), toYear: isOngoing ? null : Math.max(...years) };
}

const toYears = (from: number, to: number | null): Words => {
  if (to === null) return { en: `Since ${from}`, he: `מ-${from}` };
  return from === to ? String(from) : { en: `${from} to ${to}`, he: `${from} עד ${to}` };
};

export function toFacts({ founded, turnover, staff, certificates, projects, approvals, other }: Company, language: Language): Facts {
  const told = (words: Words) => (typeof words === 'string' ? words : words[language]).trim();
  return {
    foundedYear: numberOf(founded),
    turnover: turnover.flatMap(({ year, nis }) => ({ year, nis: numberOf(nis) })).filter((one): one is Facts['turnover'][number] => one.nis !== null),
    staff: staff.map(({ role, count, detail }) => ({ role: told(role), count: numberOf(count) ?? 0, detail: told(detail) || null })),
    certificates: certificates.split(',').map((one) => one.trim()).filter(Boolean),
    projects: projects.map(({ customer, customerType, what, years, nis }) => ({
      customer: told(customer), customerType: told(customerType), ...yearsOf(told(years)), nis: numberOf(nis), description: told(what),
    })),
    other: [
      ...KEYS.flatMap((key) => (approvals[key] === 'unknown' ? [] : told(APPROVALS[key][approvals[key]]))),
      ...other.map(told),
    ],
  };
}

/** `example` has both languages of the words that did not change. */
export function toCompany(facts: Facts, example: Company): Company {
  const known = new Map<string, Text>();
  const learn = (...all: Words[]) => {
    for (const words of all) if (typeof words !== 'string') known.set(words.he, words).set(words.en, words);
  };
  for (const { role, detail } of example.staff) learn(role, detail);
  for (const { customer, customerType, what } of example.projects) learn(customer, customerType, what);
  const words = (text: string): Words => known.get(text) ?? text;
  const nis = (value: number) => value.toLocaleString('en-US');
  const years = new Set([...example.turnover, ...facts.turnover].map(({ year }) => year));
  const has = ({ en, he }: Text) => facts.other.includes(en) || facts.other.includes(he);
  const isApproval = new Set(KEYS.flatMap((key) => Object.values(APPROVALS[key]).flatMap(({ en, he }) => [en, he])));
  const approval = (key: keyof Company['approvals']): Reply =>
    (has(APPROVALS[key].yes) ? 'yes' : has(APPROVALS[key].no) ? 'no' : 'unknown');
  return {
    founded: facts.foundedYear === null ? '' : String(facts.foundedYear),
    turnover: [...years].sort().map((year) => {
      const told = facts.turnover.find((one) => one.year === year);
      return { year, nis: told ? nis(told.nis) : '' };
    }),
    staff: facts.staff.map(({ role, count, detail }) => ({ role: words(role), count: String(count), detail: words(detail ?? '') })),
    certificates: facts.certificates.join(', '),
    projects: facts.projects.map((one) => ({
      customer: words(one.customer), customerType: words(one.customerType), what: words(one.description),
      years: toYears(one.fromYear, one.toYear), nis: one.nis === null ? '' : nis(one.nis),
    })),
    approvals: { registered: approval('registered'), books: approval('books'), clearance: approval('clearance') },
    other: facts.other.filter((one) => !isApproval.has(one)).map(words),
  };
}

type Answer = { visitor: string; text: string; asksYes: boolean; company?: Facts } | { refused: string };

/**
 * The conversation of the agent, on the server that this page came from. The server knows the conversation
 * by a number that is kept only here, so closing the page ends it.
 */
export function connectChat(example: TenderSource['company'], send: typeof fetch = (...request) => fetch(...request)): NonNullable<TenderSource['say']> {
  let visitor: string | null = null;
  // The facts stay in the language of the first message, so that a switch of the language is no change of them.
  let factsIn: Language | undefined;
  return async (message, company, language): Promise<ChatReply> => {
    factsIn ??= language;
    const response = await send('api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ visitor, message, company: toFacts(company, factsIn) }),
      signal: AbortSignal.timeout(90_000),
    });
    const answer = await response.json() as Answer;
    if ('refused' in answer) {
      if (answer.refused === 'too_many_messages' || answer.refused === 'busy') return { refused: answer.refused };
      throw new Error(`The message was refused: ${answer.refused}`);
    }
    visitor = answer.visitor;
    const { text, asksYes } = answer;
    return { text, asksYes, ...(answer.company ? { company: toCompany(answer.company, await example()) } : {}) };
  };
}
