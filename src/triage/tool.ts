import { findSaved } from '../source/mr-gov-il/documents.ts';
import type { TriageRequestKind } from '../store/triage.ts';
import type { Store } from '../store/store.ts';
import type { Source } from '../tender/card.ts';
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
  /** Documents on the official page that were not downloaded. */
  missing: string[];
}

/** The tender from the database, with those of its documents that were downloaded. Asks nothing from the site. */
export async function tenderFiles({ store, folder }: TriageContext, publicationNumber: string): Promise<TenderFiles> {
  const tender = store.tenders.getTenderDetails(publicationNumber);
  if (!tender) throw new Error(`The page of tender ${publicationNumber} is not in the database. Sync first`);
  const { saved, missing } = await findSaved(tender.documents, folder, publicationNumber);
  if (saved.length === 0) throw new Error(`No document of tender ${publicationNumber} is here. Download with: pnpm tenders:documents ${publicationNumber}`);
  return {
    tender,
    documents: saved.map(({ id, file, document }) => ({ id, file, name: document.name, publishedAt: document.publishedAt })),
    missing: missing.map(({ name }) => name),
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

/** The quote and where it is, such as `"…" (חוברת המכרז, עמ' 3)`. */
export function renderSource(source: Source, documents: readonly TriageDocument[]): string {
  return `"${shown(source.quote)}" (${renderPlace(source, documents)})`;
}

export function renderPlace({ documentId, page, section }: Pick<Source, 'documentId' | 'page' | 'section'>, documents: readonly TriageDocument[]): string {
  const name = documents.find(({ id }) => id === documentId)?.name ?? documentId;
  return [shown(name), page === null ? null : `עמ' ${page}`, section === null ? null : `בסעיף "${shown(section)}"`].filter(Boolean).join(', ');
}

/** What the person has to know about documents that were left out. */
export function renderLeftOut(unread: readonly { documentId: string }[], { documents, missing }: Pick<TenderFiles, 'documents' | 'missing'>): string[] {
  const names = [...unread.map((d) => renderPlace({ ...d, page: null, section: null }, documents)), ...missing.map(shown)];
  return names.length === 0 ? [] : [`מסמכים שלא נקראו: ${names.join('; ')}`];
}
