import type { BusinessType } from '../business-types.ts';

/** The same words in both languages of the app. */
export interface Text {
  en: string;
  he: string;
}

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

/** What a triage is doing now. A step that asks the person about the company will come before `comparing`. */
export type TriageStep = 'reading' | 'comparing';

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
