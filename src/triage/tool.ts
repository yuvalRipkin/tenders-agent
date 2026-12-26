import { findSaved } from '../source/mr-gov-il/documents.ts';
import type { TriageRequestKind } from '../store/triage.ts';
import type { Store } from '../store/store.ts';
import type { Card, PageToCheck, Source } from '../tender/card.ts';
import type { TenderDetails } from '../tender/tender.ts';
import { errorText } from '../log.ts';
import { outsideText, plain } from '../text.ts';
import { TriageError, type TriageClient } from './client.ts';
import type { TriageDocument } from './contract.ts';

/** What every triage tool works with. */
export interface TriageContext {
  store: Store;
  client: TriageClient;
  /** Of downloaded documents, with a folder for each tender. The service sees the same one. */
  folder: string;
  now: () => Date;
}

export interface TenderFiles {
  tender: TenderDetails;
  documents: TriageDocument[];
  /** What is on the official page and not among the documents here, in Hebrew. */
  gaps: string[];
}

/** The tender from the database, with those of its documents that were downloaded. Asks nothing from the site. */
export async function tenderFiles({ store, folder }: TriageContext, publicationNumber: string): Promise<TenderFiles> {
  const tender = store.tenders.getTenderDetails(publicationNumber);
  if (!tender) throw new Error(`The page of tender ${publicationNumber} is not in the database. Sync first`);
  const { saved, missing, unlisted } = await findSaved(tender.documents, folder, publicationNumber);
  if (saved.length === 0) throw new Error(`No document of tender ${publicationNumber} is here. Download with: pnpm tenders:documents ${publicationNumber}`);
  return {
    tender,
    documents: saved.map(({ id, file, document }) => ({ id, file, name: document.name || id, publishedAt: document.publishedAt })),
    gaps: [
      ...(missing.length === 0 ? [] : [`מסמכים שלא הורדו: ${missing.map(({ name }) => shown(name)).join('; ')}`]),
      ...(tender.problems.length === 0 ? [] : [`חלקים בעמוד הרשמי שלא נקראו: ${tender.problems.length}`]),
      ...(unlisted === 0 ? [] : [`קבצים שהורדו ולא מופיעים בסנכרון האחרון, ולכן לא נקראו: ${unlisted}`]),
    ],
  };
}

/** Asks the service and saves what it answered and cost, also when it failed. */
export async function recorded<T extends { costUsd: number }>(
  { store, now }: TriageContext,
  request: { publicationNumber: string; kind: TriageRequestKind; companyId: string | null; question: string | null; maxCostUsd: number },
  ask: () => Promise<T>,
): Promise<T> {
  const { maxCostUsd, ...about } = request;
  // Saved first at the highest cost, so that a crash cannot hide what was spent.
  const id = store.triage.start(about, maxCostUsd, now());
  try {
    const result = await ask();
    store.triage.finish(id, { result, error: null, costUsd: result.costUsd }, now());
    return result;
  } catch (error) {
    const costUsd = error instanceof TriageError ? (error.costUsd ?? maxCostUsd) : maxCostUsd;
    store.triage.finish(id, { result: null, error: errorText(error), costUsd }, now());
    throw error;
  }
}

/** Text of a document or a model, on one line and as plain text. */
export const shown = (text: string) => plain(outsideText(text, 700));

type Place = Pick<Source, 'documentId' | 'page' | 'section'>;

/** The quote and where it is, such as `"…" (חוברת המכרז, עמ' 3)`. */
export function renderSource(source: Source, documents: readonly TriageDocument[]): string {
  return `"${shown(source.quote)}" (${renderPlace(source, documents)})`;
}

function renderPlace({ documentId, page, section }: Place, documents: readonly TriageDocument[]): string {
  const name = documents.find(({ id }) => id === documentId)?.name ?? documentId;
  return [shown(name), page === null ? null : `עמ' ${page}`, section === null ? null : `בסעיף "${shown(section)}"`].filter(Boolean).join(', ');
}

function grouped<T, K>(items: readonly T[], key: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
  return groups;
}

/** Several places in few words, such as `חוברת המכרז, עמ' 1-5, 8; נספח`. */
export function renderPlaces(places: readonly Place[], documents: readonly TriageDocument[]): string {
  return [...grouped(places, (p) => p.documentId)].map(([documentId, inIt]) => {
    const pages = [...new Set(inIt.flatMap((p) => p.page ?? []))].sort((a, b) => a - b);
    const starts = pages.filter((page) => !pages.includes(page - 1));
    const ranges = starts.map((start) => {
      const end = pages.find((page) => page >= start && !pages.includes(page + 1)) ?? start;
      return end === start ? `${start}` : `${start}-${end}`;
    });
    const sections = [...new Set(inIt.flatMap((p) => p.section ?? []))].map((s) => `"${shown(s)}"`);
    return [
      renderPlace({ documentId, page: null, section: null }, documents),
      ...(ranges.length === 0 ? [] : [`עמ' ${ranges.join(', ')}`]),
      ...(sections.length === 0 ? [] : [`בסעיפים ${sections.join(', ')}`]),
    ].join(', ');
  }).join('; ');
}

/** Of the tender card. A tool that looks for something else says so in its own words. */
const WHY: Record<PageToCheck['why'], string> = {
  no_text: 'בלי טקסט, כנראה סריקה',
  picture: 'יש תמונה שלא נקראה',
  garbled: 'הטקסט משובש',
  not_read: 'לא נקרא',
  quote_not_found: 'ייתכן שיש תנאי שלא זוהה בוודאות',
  words_only: 'מוזכרות מילים של תנאי סף ולא נמצא תנאי',
};

/** What the person has to look at, because it was not read. One line for each reason. */
export function renderToCheck({ pagesToCheck, unreadDocuments }: Pick<Card, 'pagesToCheck' | 'unreadDocuments'>, { documents, gaps }: TenderFiles, ownWords: Partial<typeof WHY> = {}): string[] {
  const words = { ...WHY, ...ownWords };
  const unread = unreadDocuments.map((d) => `${renderPlace({ ...d, page: null, section: null }, documents)} (${shown(d.reason)})`);
  return [
    ...[...grouped(pagesToCheck, (p) => p.why)].map(([why, places]) => `${words[why]}: ${renderPlaces(places, documents)}`),
    ...(unread.length === 0 ? [] : [`מסמכים שלא נקראו: ${unread.join('; ')}`]),
    ...gaps,
  ];
}
