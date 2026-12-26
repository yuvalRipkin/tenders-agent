import { isEmptyCompany, type Company } from '../company.ts';
import type { Store } from '../store/store.ts';
import type { Card, Condition, DatesAndPapers, Source } from '../tender/card.ts';
import type { Language } from './text.ts';

/** One thing that a triage found in the documents of a tender, with the words it was found in. */
export interface Found {
  text: string;
  quote: string;
  /** Such as `Booklet, page 5`. */
  place: string;
  why?: string | null;
  /** What would settle a condition that is not known. */
  missing?: string | null;
  /** `2027-01-12` or `2027-01-12T12:00`, in Israel. */
  when?: string | null;
  /** What makes a date less sure, such as two sources that disagree. */
  note?: string | null;
}

/** `total` can be higher than the number of items. */
export interface FoundList {
  total: number;
  items: Found[];
}

/** What a finished triage says about one tender. Null for a list that nobody looked for. */
export interface Reading {
  verdict: string;
  notMet: FoundList | null;
  unknown: FoundList | null;
  met: FoundList | null;
  dates: FoundList | null;
  /** To hand in with the offer. */
  papers: FoundList | null;
  scoring: FoundList | null;
  risks: FoundList | null;
  /** What nobody read or could match, in words for the person: something that decides can be there. */
  gaps: string[];
  /** The facts of the company changed after the triage, so what it says about the conditions can be old. */
  isOutdated: boolean;
}

/** The triages that the conversation can use. Each app has its own way to keep and to start one. */
export interface TriageDesk {
  find(publicationNumber: string, company: Company, language: Language): Reading | null;
  /** The tenders that have one. */
  done(): string[];
  /**
   * Starts one, when this app can. Gives what to tell the person, with the cost. Only the person's own words
   * lead here.
   */
  start(publicationNumber: string, company: Company, language: Language): string;
}

const VERDICT: Record<Language, Record<Card['recommendation'] | 'none', string>> = {
  he: {
    go: 'כל תנאי הסף שנמצאו מתקיימים', check_first: 'לבדוק את התנאים והמסמכים לפני שמחליטים',
    no: 'לא מתאים כרגע: יש תנאי סף שלא מתקיים', none: 'נקראו רק המועדים והניירות. התנאים לא נבדקו מול החברה',
  },
  en: {
    go: 'Every condition that was found is met', check_first: 'Check the conditions and papers before you decide',
    no: 'Does not fit right now: a condition is not met', none: 'Only the dates and papers were read. The conditions were not checked against the company',
  },
};
const MOST_PLACES = 6;
const PAGE = { he: "עמ'", en: 'page' };
const LESS_SURE = {
  he: { unclear: 'המקורות לא מסכימים על המועד', counted: 'התאריך חושב מהמועד האחרון להגשה' },
  en: { unclear: 'the sources disagree about this date', counted: 'worked out from the deadline' },
};
const GAPS = {
  he: { unread: (names: string) => `לא נקראו: ${names}`, pages: (places: string) => `עמודים שלא נקראו או שלא ברורים: ${places}`, changes: (text: string) => `שינוי שלא ברור למה הוא שייך: ${text}` },
  en: { unread: (names: string) => `Not read: ${names}`, pages: (places: string) => `Pages that were not read or are not clear: ${places}`, changes: (text: string) => `A change that could not be matched: ${text}` },
};
const TELL_FIRST = {
  he: 'טריאז משווה את התנאים לפרטי החברה, ועוד אין לי כאלה. קודם כדאי לספר לי עליה: שנת ייסוד, מחזור, עובדים, תעודות ופרויקטים.',
  en: 'A triage compares the conditions with the facts of your company, and I have none yet. Tell me about it first: founding year, turnover, staff, certificates and projects.',
};
const NOT_HERE = {
  he: 'עוד אי אפשר להתחיל טריאז מהשיחה. מריצים אותו על השרת, אחרי הורדת המסמכים: pnpm paid:card עם מספר המכרז. אחרי שהוא מסתיים אענה מתוכו.',
  en: 'A triage cannot be started from the conversation yet. It runs on the server, after the documents are downloaded: pnpm paid:card with the number of the tender. Once it is done, I answer from it.',
};

/** The triages in the database of the agent. */
export class SavedTriages implements TriageDesk {
  readonly #store: Store;
  readonly #companyId: string;

  constructor(store: Store, companyId: string) {
    this.#store = store;
    this.#companyId = companyId;
  }

  done(): string[] {
    return this.#store.triage.tendersWithResult(this.#companyId);
  }

  find(publicationNumber: string, _company: Company, language: Language): Reading | null {
    const { triage, chat, tenders } = this.#store;
    const saved = triage.lastCard(publicationNumber, this.#companyId);
    const list = triage.lastDatesAndPapers(publicationNumber);
    if (!saved && !list) return null;
    const documents = tenders.getTenderDetails(publicationNumber)?.documents ?? [];
    const placeOf = ({ documentId, page, section }: Source) => [
      documents.find(({ url }) => url.includes(documentId))?.name ?? documentId,
      ...(page === null ? [] : [`${PAGE[language]} ${page}`]),
      ...(section === null ? [] : [section]),
    ].join(', ');
    const all = (items: Found[]): FoundList => ({ total: items.length, items });
    const conditions = (status: Condition['status']) => saved && all(saved.card.conditions
      .filter((c) => c.status === status && c.group === 'decides')
      .map(({ requirement, source, reason, missingFact }) => ({ text: requirement, quote: source.quote, place: placeOf(source), why: reason, missing: missingFact })));
    const points = (found: Card['risks'] | undefined) => (found ? all(found.map(({ text, source }) => ({ text, quote: source.quote, place: placeOf(source) }))) : null);
    const read = [saved?.card, list?.list].filter((one) => !!one);
    const unread = new Set(read.flatMap((one) => one.unreadDocuments.map(({ documentId }) => placeOf({ documentId, page: null, section: null, quote: '' }))));
    const pages = new Set(read.flatMap((one) => one.pagesToCheck.map((page) => placeOf({ ...page, quote: '' }))));
    const gaps = GAPS[language];
    const few = (all: Set<string>) => [...[...all].slice(0, MOST_PLACES), ...(all.size > MOST_PLACES ? [`+${all.size - MOST_PLACES}`] : [])].join('; ');
    const changedAt = chat.companyChangedAt(this.#companyId);
    return {
      verdict: VERDICT[language][saved?.card.recommendation ?? 'none'],
      notMet: conditions('unmet'), unknown: conditions('unknown'), met: conditions('met'),
      dates: list && all(datesOf(list.list, placeOf, language)),
      papers: list && all(list.list.papers.filter((p) => p.stage === 'offer' && !p.isCancelled).map(({ name, source }) => ({ text: name, quote: source.quote, place: placeOf(source) }))),
      scoring: points(saved?.card.criteria), risks: points(saved?.card.risks),
      gaps: [
        ...(unread.size > 0 ? [gaps.unread(few(unread))] : []), ...(pages.size > 0 ? [gaps.pages(few(pages))] : []),
        ...new Set(read.flatMap((one) => one.unmatchedChanges.map(({ text }) => gaps.changes(text)))),
      ],
      isOutdated: saved !== null && changedAt !== null && changedAt > saved.finishedAt,
    };
  }

  start(_publicationNumber: string, company: Company, language: Language): string {
    // Without facts the command compares with the made-up company, and that card says nothing about this one.
    return isEmptyCompany(company) ? TELL_FIRST[language] : NOT_HERE[language];
  }
}

const datesOf = ({ dates }: DatesAndPapers, placeOf: (source: Source) => string, language: Language): Found[] =>
  dates.filter((d) => d.status !== 'replaced').map((d) => ({
    text: d.text, quote: d.source.quote, place: placeOf(d.source), when: d.date && (d.time ? `${d.date}T${d.time}` : d.date),
    note: d.status === 'unclear' ? LESS_SURE[language].unclear : d.isCounted ? LESS_SURE[language].counted : null,
  }));

/** A day of a reading for people, such as `12.01.2027, 12:00`. */
export function showDay(when: string, language: Language): string {
  const [day = '', time] = when.split('T');
  const shown = day.split('-').reverse().join(language === 'he' ? '.' : '/');
  return time ? `${shown}, ${time}` : shown;
}
