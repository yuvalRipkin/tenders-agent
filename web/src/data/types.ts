import type { BusinessType } from '../business-types.ts';

/** The same words in both languages of the app. */
export interface Text {
  en: string;
  he: string;
}

/** Words of the example are in both languages. Words that a person typed are as they typed them. */
export type Words = Text | string;

/** What the agent decided about a tender, for the company that it works for. */
export type Judgment =
  | { verdict: 'match' | 'unclear' | 'reject'; score: number; reason: Text }
  | { verdict: 'excluded'; word: string }
  | { verdict: 'not-judged' };

export interface Tender {
  id: string;
  title: Text;
  publisher: Text;
  /** Israel time, such as 2027-01-05T16:00. */
  closesAt: string;
  url: string;
  /** Up to three. None means that it was not sorted. */
  types: BusinessType[];
  judgment: Judgment;
}

export interface TenderList {
  /** The day the official site was read. */
  readOn: string;
  /** Tenders on the official list that nobody can bid on. */
  notListed: { pastDeadline: number; noDeadline: number };
  tenders: Tender[];
}

/** One thing that was found in the documents, with the words it was found in. */
export interface Finding {
  text: Text;
  quote: string;
  source: Text;
  /** A day, or a day and a time in Israel. Only for a date, and null when the documents give no day. */
  when?: string | null;
  why?: Text;
  missing?: Text;
  /** What a condition was checked against. */
  basis?: Text;
}

/** `total` can be higher than the number of items, when not all were saved for the demo. */
export interface Findings {
  total: number;
  items: Finding[];
}

export interface Triage {
  tenderId: string;
  verdict: Text;
  conditions: { notMet: Findings; unknown: Findings; met: Findings };
  dates: Findings;
  papers: { withOffer: Findings; ifAsked: number; fromWinner: number };
  scoring: Findings;
  risks: Findings;
}

export type Reply = 'yes' | 'no' | 'unknown';

/** Something the tender asks for and the company facts do not answer. */
export interface Question {
  id: string;
  text: Text;
  quotes: string[];
  source: Text;
}

/** By the id of the question. A question that was skipped is not here. */
export type Replies = Readonly<Record<string, Reply>>;

export interface StaffRole {
  role: Words;
  count: string;
  detail: Words;
}

export interface Project {
  customer: Words;
  /** Such as a local authority or a private company. */
  customerType: Words;
  what: Words;
  years: Words;
  nis: string;
}

/** What the agent compares a tender with, as a person writes it. */
export interface Company {
  founded: string;
  turnover: { year: number; nis: string }[];
  staff: StaffRole[];
  certificates: string;
  projects: Project[];
  approvals: Record<'registered' | 'books' | 'clearance', Reply>;
  /** Anything else, one fact each. */
  other: Words[];
}

export type CompanyPart = keyof Company;

/** What the agent answers in the conversation. */
export type ChatReply =
  | {
    /** Markdown, with headings, lists and links only. */
    text: string;
    /** It proposes a change, and waits for a yes or a no. */
    asksYes: boolean;
    /** The tenders that it is about, in its order. */
    shown: string[];
    /** The person asked for a triage of this tender. The app runs it, with its questions. */
    starts: string | null;
    /** The facts of the company after the message. The same object when it changed nothing. */
    company: Company;
  }
  | { refused: Refusal };

/** `ended`: the agent deleted the conversation. `company`: it cannot use the facts of the form. */
export type Refusal = 'too_many_messages' | 'busy' | 'ended' | 'company';

export interface Answer {
  question: Text;
  answer: Text;
  source: Text;
  quote?: string;
  tenderIds: string[];
}

export type RemovalReason = 'excluded' | 'deadline_passed' | 'already_decided';

export interface RunStep {
  name: 'filter' | 'evaluate' | 'investigate' | 'compose_report' | 'persist';
  ms: number;
  costUsd: number;
  removed: { reason: RemovalReason; count: number }[];
  judged: ('match' | 'reject' | 'unclear')[];
}

export interface Run {
  tenders: number;
  steps: RunStep[];
  ending: Text;
}

export interface Runs {
  ranOn: string;
  runs: Run[];
}
