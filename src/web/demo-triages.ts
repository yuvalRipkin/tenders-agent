import type { Company } from '../company.ts';
import { factsOf, type Facts } from './facts.ts';
import type { Language } from '../chat/text.ts';
import type { Found, FoundList, Reading, TriageDesk } from '../chat/readings.ts';
import { judgeWith, type SavedQuestion } from '../../web/src/data/saved-questions.ts';
import type { Finding, Findings, Replies, Triage } from '../../web/src/data/types.ts';

/** The files of the app with the triages that it shows, and the questions of the one that it replays. */
export interface SavedForDemo {
  triages: readonly Triage[];
  questions: SavedQuestion[];
  /** The one that the app shows only after the person starts it. */
  toReplay: string;
  /** The company that these triages were made for. */
  company: Facts;
}

const TEXTS = {
  he: {
    starts: 'מתחיל. בהדגמה זה טריאז שמור, ולכן הוא לא עולה כסף. קודם כמה שאלות על מה שחסר בפרטי החברה.',
    none: 'בהדגמה אין טריאז שמור של המכרז הזה, ולכן אי אפשר לקרוא כאן את המסמכים שלו. אפשר לבקש לראות אילו מכרזים כבר עברו טריאז. בסוכן האמיתי טריאז אחד עולה בין סנט אחד ל-17 סנט.',
  },
  en: {
    starts: 'Starting. In the demo this is a saved triage, so it costs nothing. First, a few questions about what your company details don’t answer.',
    none: 'The demo has no saved triage of this tender, so its documents cannot be read here. You can ask which tenders have a triage. In the real agent, one triage costs between 1 and 17 cents.',
  },
};

/** The triages that the app shows, for the conversation of one visitor. It knows the same as the pages do. */
export class DemoTriages implements TriageDesk {
  readonly #saved: SavedForDemo;
  #replies: Replies | null = null;
  #started: string | null = null;

  constructor(saved: SavedForDemo) {
    this.#saved = saved;
  }

  /** What the person answered on the page, once that triage is done. Null when it is not. */
  answered(replies: Replies | null): void {
    this.#replies = replies;
  }

  /** The tender whose triage the last message started, once. */
  takeStarted(): string | null {
    const started = this.#started;
    this.#started = null;
    return started;
  }

  done(): string[] {
    const { triages, toReplay } = this.#saved;
    return triages.map(({ tenderId }) => tenderId).filter((id) => id !== toReplay || this.#replies);
  }

  find(publicationNumber: string, company: Company, language: Language): Reading | null {
    const { triages, questions, toReplay, company: comparedWith } = this.#saved;
    const saved = this.done().includes(publicationNumber) ? triages.find(({ tenderId }) => tenderId === publicationNumber) : undefined;
    if (!saved) return null;
    const triage = publicationNumber === toReplay ? judgeWith(saved, questions, this.#replies ?? {}) : saved;
    const list = ({ total, items }: Findings): FoundList => ({ total, items: items.map((one) => toFound(one, language)) });
    return {
      verdict: triage.verdict[language],
      notMet: list(triage.conditions.notMet), unknown: list(triage.conditions.unknown), met: list(triage.conditions.met),
      dates: list(triage.dates), papers: list(triage.papers.withOffer), scoring: list(triage.scoring), risks: list(triage.risks),
      isOutdated: !isSameCompany(factsOf(company), comparedWith),
    };
  }

  start(publicationNumber: string, language: Language): string {
    if (publicationNumber !== this.#saved.toReplay) return TEXTS[language].none;
    this.#started = publicationNumber;
    return TEXTS[language].starts;
  }
}

const toFound = ({ text, quote, source, why, basis, missing, when }: Finding, language: Language): Found => ({
  text: text[language], quote, place: source[language], why: (why ?? basis)?.[language] ?? null, missing: missing?.[language] ?? null, when: when ?? null,
});

/** The numbers alone, because the form keeps the words in the language of the visitor. */
function isSameCompany(a: Facts, b: Facts): boolean {
  const numbers = ({ foundedYear, turnover, staff, certificates, projects }: Facts) => JSON.stringify([
    foundedYear, turnover.map(({ year, nis }) => [year, nis]), staff.map(({ count }) => count), certificates, projects.map(({ fromYear, toYear, nis }) => [fromYear, toYear, nis]),
  ]);
  return numbers(a) === numbers(b);
}
