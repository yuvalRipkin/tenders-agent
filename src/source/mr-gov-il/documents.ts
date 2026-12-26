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

/**
 * Which documents of a tender `saveDocuments` has put in `root/<publicationNumber>`. `unlisted` are files
 * that are there and not among the documents, such as one that was published after the last sync.
 */
export async function findSaved(
  documents: readonly TenderDocument[], root: string, publicationNumber: string,
): Promise<{ saved: FoundDocument[]; missing: TenderDocument[]; unlisted: number }> {
  const byId = await filesById(path.join(root, publicationNumber));
  const saved = new Map<string, FoundDocument>();
  const missing: TenderDocument[] = [];
  for (const document of documents) {
    // A link that is not to a document was not downloaded either, and the others can still be read.
    const id = idIn(document.url);
    const file = id && byId.get(id);
    if (id && file) saved.set(id, { document, id, file: `${publicationNumber}/${file}` });
    else missing.push(document);
  }
  const unlisted = [...byId].filter(([id, file]) => !file.startsWith('half-') && !saved.has(id)).length;
  return { saved: [...saved.values()], missing, unlisted };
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
  const id = idIn(url);
  if (!id) throw new Error(`No document id in ${url}`);
  return id;
}

const idIn = (url: string): string | undefined =>
  /\/p\/attachment\/([0-9A-F]+)\//i.exec(new URL(url).pathname)?.[1]?.toUpperCase();

/** By the content, because the address does not show the type. */
function fileType(content: Uint8Array): string {
  const bytes = Buffer.from(content);
  // First, because a ZIP that holds a PDF can have the mark of a PDF near its start.
  if (bytes.subarray(0, 4).equals(Buffer.from('PK\x03\x04'))) {
    const names = zipNames(bytes);
    // Other forms of Office files, such as those with macros, hold the same parts.
    if (names.some((name) => /vbaProject\.bin$|^xl\/workbook\.bin$/.test(name))) return 'office-macros';
    if (names.includes('word/document.xml')) return 'docx';
    if (names.includes('xl/workbook.xml')) return 'xlsx';
    return 'zip';
  }
  if (bytes.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))) return 'office97';
  if (bytes.subarray(0, 1024).includes('%PDF-')) return 'pdf';
  return 'unknown';
}

/** The names in the list at the end of a ZIP file. What a file inside it holds is not looked at. */
function zipNames(bytes: Buffer): string[] {
  const names: string[] = [];
  const end = bytes.lastIndexOf('PK\x05\x06');
  if (end === -1 || end + 20 > bytes.length) return names;
  let at = bytes.readUInt32LE(end + 16);
  while (at + 46 <= end && bytes.readUInt32LE(at) === 0x02014b50) {
    const length = bytes.readUInt16LE(at + 28);
    names.push(bytes.toString('utf8', at + 46, at + 46 + length));
    at += 46 + length + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
  }
  return names;
}
