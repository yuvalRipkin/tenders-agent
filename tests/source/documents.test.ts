import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseDetailPage } from '../../src/source/mr-gov-il/parse.ts';
import { documentId, saveDocuments } from '../../src/source/mr-gov-il/documents.ts';
import { SourceBlockedError } from '../../src/source/polite-fetcher.ts';
import type { TenderDocument } from '../../src/tender/tender.ts';

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), 'documents-'));
});
afterEach(() => {
  rmSync(folder, { recursive: true });
});

/** Each file in it is a PDF or a Word file that was not compressed, as far as its first bytes tell. */
function zip(...names: string[]): string {
  const number = (value: number, bytes: number) => Array.from({ length: bytes }, (_, i) => String.fromCharCode((value >> (8 * i)) & 255)).join('');
  const files = names.map((name) => `PK\x03\x04${'\0'.repeat(22)}${number(name.length, 2)}\0\0${name}%PDF- word/document.xml`).join('');
  const list = names.map((name) => `PK\x01\x02${'\0'.repeat(24)}${number(name.length, 2)}${'\0'.repeat(16)}${name}`).join('');
  return `${files}${list}PK\x05\x06${'\0'.repeat(8)}${number(list.length, 4)}${number(files.length, 4)}\0\0`;
}

const document = (id: string): TenderDocument => ({
  name: `booklet ${id}`,
  description: null,
  publishedAt: null,
  url: `https://mr.gov.il/ilgstorefront/he/p/attachment/${id}/${encodeURIComponent('חוברת המכרז')}`,
});
const downloads = (...answers: (string | Error)[]) => ({
  download: vi.fn(() => {
    const answer = answers.shift()!;
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(Buffer.from(answer, 'latin1'));
  }),
});

describe('saveDocuments', () => {
  it.each([
    ['%PDF-1.7 text', 'pdf'],
    [zip('[Content_Types].xml', 'word/document.xml'), 'docx'],
    [zip('xl/workbook.xml'), 'xlsx'],
    [zip('xl/workbook.xml', 'xl/vbaProject.bin'), 'office-macros'],
    [zip('booklet.pdf'), 'zip'],
    ['PK\x03\x04 broken word/document.xml', 'zip'],
    ['\xd0\xcf\x11\xe0 old', 'office97'],
    ['text', 'unknown'],
  ])('names a file by its content, case %#: %s', async (content, type) => {
    const { saved } = await saveDocuments(downloads(content), [document('0A')], folder);
    expect(saved[0]?.file).toBe(path.join(folder, `0A.${type}`));
    expect(readFileSync(saved[0]!.file, 'latin1')).toBe(content);
  });

  it('asks for each document once, also in a later run', async () => {
    const site = downloads('%PDF-1', '%PDF-2');
    await saveDocuments(site, [document('0A'), document('0A')], folder);
    const { saved } = await saveDocuments(site, [document('0A'), document('0B')], folder);
    expect(site.download).toHaveBeenCalledTimes(2);
    expect(saved.map(({ file }) => path.basename(file))).toEqual(['0A.pdf', '0B.pdf']);
  });

  it('reports a file that failed and goes on', async () => {
    const site = downloads(new Error('answered 404'), '%PDF-');
    const { saved, problems } = await saveDocuments(site, [document('0A'), document('0B')], folder);
    expect(problems).toEqual(['document "booklet 0A": answered 404']);
    expect(saved).toHaveLength(1);
  });

  it('stops when the site refuses, and keeps what it saved', async () => {
    const site = downloads('%PDF-', new SourceBlockedError('403'), '%PDF-');
    await expect(
      saveDocuments(site, ['0A', '0B', '0C'].map(document), folder),
    ).rejects.toThrow(SourceBlockedError);
    expect(readdirSync(folder)).toEqual(['0A.pdf']);
  });

  it('knows the address of every document on a saved page', () => {
    const html = readFileSync(new URL('../fixtures/mr-gov-il/detail-4000620575.html', import.meta.url), 'utf8');
    const ids = parseDetailPage(html).documents.map(({ url }) => documentId(url));
    expect(ids).toHaveLength(6);
    expect(new Set(ids).size).toBe(6);
  });
});
