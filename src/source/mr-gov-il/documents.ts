import { mkdir, readdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { TenderDocument } from '../../tender/tender.ts';
import { isSourceFailure, type PoliteFetcher } from '../polite-fetcher.ts';

export interface SavedDocument {
  document: TenderDocument;
  file: string;
}

export interface SavedDocuments {
  saved: SavedDocument[];
  problems: string[];
}

/**
 * Downloads the documents that are not in the folder yet. A new version of a document has a new
 * address on the site, so a file that is there is never asked for again. One bad file is a
 * problem and the rest go on. When the site refuses, it throws, and what was saved stays.
 */
export async function saveDocuments(
  fetcher: Pick<PoliteFetcher, 'download'>,
  documents: readonly TenderDocument[],
  folder: string,
): Promise<SavedDocuments> {
  await mkdir(folder, { recursive: true });
  const byId = await filesById(folder);
  const saved: SavedDocument[] = [];
  const problems: string[] = [];
  for (const document of documents) {
    try {
      const id = documentId(document.url);
      let name = byId.get(id);
      if (!name) {
        const bytes = await fetcher.download(document.url);
        name = `${id}.${fileType(bytes)}`;
        // Rename is atomic, so a crash cannot leave half a file. The name of a half one is not an id.
        const half = path.join(folder, `half-${name}`);
        await writeFile(half, bytes);
        await rename(half, path.join(folder, name));
        byId.set(id, name);
      }
      saved.push({ document, file: path.join(folder, name) });
    } catch (error) {
      if (isSourceFailure(error)) throw error;
      problems.push(`document ${JSON.stringify(document.name)}: ${(error as Error).message}`);
    }
  }
  return { saved, problems };
}

export interface FoundDocument {
  document: TenderDocument;
  id: string;
  /** Inside `root`, such as `4000627050/0A1B.pdf`. */
  file: string;
}

/** Which documents of a tender `saveDocuments` has put in `root/<publicationNumber>`. */
export async function findSaved(
  documents: readonly TenderDocument[], root: string, publicationNumber: string,
): Promise<{ saved: FoundDocument[]; missing: TenderDocument[] }> {
  const byId = await filesById(path.join(root, publicationNumber));
  const saved = new Map<string, FoundDocument>();
  const missing: TenderDocument[] = [];
  for (const document of documents) {
    const id = documentId(document.url);
    const file = byId.get(id);
    if (file) saved.set(id, { document, id, file: `${publicationNumber}/${file}` });
    else missing.push(document);
  }
  return { saved: [...saved.values()], missing };
}

async function filesById(folder: string): Promise<Map<string, string>> {
  const files = await readdir(folder).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  return new Map(files.map((file) => [path.parse(file).name, file]));
}

/** The site's own id of a document, which is safe as a file name. */
export function documentId(url: string): string {
  const id = /\/p\/attachment\/([0-9A-F]+)\//i.exec(new URL(url).pathname)?.[1];
  if (!id) throw new Error(`No document id in ${url}`);
  return id.toUpperCase();
}

/** By the first bytes, because the address does not show the type. */
function fileType(bytes: Uint8Array): string {
  const start = Buffer.from(bytes.subarray(0, 1024));
  if (start.includes('%PDF-')) return 'pdf';
  // New Office files are ZIP files. The names of their parts are near the start or the end.
  if (start.subarray(0, 4).equals(Buffer.from('PK\x03\x04'))) {
    const all = Buffer.from(bytes);
    if (all.includes('word/document')) return 'docx';
    if (all.includes('xl/workbook')) return 'xlsx';
    return 'zip';
  }
  if (start.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))) return 'office97';
  return 'unknown';
}
