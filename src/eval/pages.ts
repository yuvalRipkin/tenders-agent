// The text of downloaded documents, page by page, as the triage service reads it. Free: no model is asked.
import { execFile } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { Source } from '../tender/card.ts';
import { holds } from './words.ts';

const PartsSchema = z.object({
  parts: z.array(z.object({ number: z.int(), text: z.string(), section: z.string().nullable(), problem: z.string().nullable() })),
});
export interface DocumentPages {
  /** The name of the file without its ending, which is the id of the document on the official page. */
  id: string;
  /** False for a Word file, which has sections instead of pages. */
  hasPages: boolean;
  parts: z.output<typeof PartsSchema>['parts'];
}

const READ = ['.pdf', '.docx'];

/** Reads every PDF and Word file of one tender with the reader of the triage service (`triage/triage/documents.py`). */
export async function readTenderPages(folder: string, tender: string): Promise<DocumentPages[]> {
  const from = path.resolve(folder, tender);
  const files = readdirSync(from).filter((name) => READ.includes(path.extname(name).toLowerCase())).sort();
  const pages: DocumentPages[] = [];
  for (const name of files) {
    const { stdout } = await promisify(execFile)(
      'uv', ['run', '--locked', 'python', '-m', 'triage.documents', path.join(from, name)],
      { cwd: 'triage', maxBuffer: 200_000_000 },
    );
    pages.push({ id: path.parse(name).name, hasPages: path.extname(name).toLowerCase() === '.pdf', parts: PartsSchema.parse(JSON.parse(stdout)).parts });
  }
  return pages;
}

/** True when the words stand in some document: on that page of a PDF, or anywhere in a Word file. */
export function standsOnPage(documents: readonly DocumentPages[], page: number | null, quote: string): boolean {
  return documents.some(({ hasPages, parts }) =>
    parts.some((part) => (page === null || !hasPages || part.number === page) && holds(part.text, quote)));
}

/** True when a quote of a tool really stands where the tool says: that document, and that page of a PDF. */
export function quoteIsThere(documents: readonly DocumentPages[], { documentId, page, quote }: Source): boolean {
  const document = documents.find(({ id }) => id === documentId);
  if (!document) return false;
  return document.parts.some((part) => (page === null || !document.hasPages || part.number === page) && holds(part.text, quote));
}
