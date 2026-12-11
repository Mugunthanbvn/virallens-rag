import { fileTypeFromBuffer } from 'file-type';
import { config } from '../config.js';
import { HttpError } from './http.js';
import { PdfCheckError, pdfPageCount } from './pdf.js';

export type FileKind = 'pdf' | 'docx' | 'txt' | 'md' | 'csv';

export const MIME: Record<FileKind, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
};

export const KIND_BY_MIME: Record<string, FileKind> = Object.fromEntries(
  Object.entries(MIME).map(([k, v]) => [v, k as FileKind]),
);

const TEXT_EXTENSIONS: Record<string, FileKind> = { txt: 'txt', text: 'txt', md: 'md', markdown: 'md', csv: 'csv' };

/** Keeps a display-safe file name: no path, no control characters, bounded length. */
export function cleanFilename(raw: string): string {
  // Browsers send UTF-8 names; busboy may hand them over decoded as latin1.
  let name = raw;
  const asUtf8 = Buffer.from(raw, 'latin1').toString('utf8');
  if (!asUtf8.includes('�') && Buffer.from(asUtf8, 'utf8').toString('latin1') === raw) name = asUtf8;
  name = name.split(/[\\/]/).pop() ?? '';
  name = name.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (name.length > 200) {
    const ext = /\.[a-z0-9]{1,8}$/i.exec(name)?.[0] ?? '';
    name = name.slice(0, 200 - ext.length) + ext;
  }
  return name || 'untitled';
}

export function extensionOf(name: string): string {
  return /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';
}

const unsupported = () =>
  new HttpError(415, 'unsupported_type', 'This file type is not supported. Upload a PDF, Word (.docx), TXT, Markdown or CSV file.');

/**
 * Decides the real type from the file's contents, not its name: PDF and DOCX by their
 * magic bytes; text files by extension plus valid UTF-8 with no NUL bytes (so a binary
 * renamed to .txt is refused). PDFs are opened to reject encrypted or broken files and
 * files over the page limit before anything is queued.
 */
export async function checkUpload(bytes: Buffer, filename: string): Promise<{ kind: FileKind; pageCount: number | null }> {
  if (bytes.length === 0) throw new HttpError(400, 'empty_file', 'This file is empty.');
  const detected = await fileTypeFromBuffer(bytes);
  if (detected?.ext === 'pdf') {
    let pages: number;
    try {
      pages = await pdfPageCount(bytes);
    } catch (err) {
      if (err instanceof PdfCheckError && err.reason === 'password') {
        throw new HttpError(422, 'password_protected', 'This PDF is password-protected. Remove the password and upload it again.');
      }
      throw new HttpError(422, 'unreadable_file', 'This PDF could not be opened. It may be damaged.');
    }
    if (pages > config.limits.maxPages) {
      throw new HttpError(413, 'too_many_pages', `This PDF has ${pages} pages. The limit is ${config.limits.maxPages}.`);
    }
    if (pages === 0) throw new HttpError(422, 'unreadable_file', 'This PDF has no pages.');
    return { kind: 'pdf', pageCount: pages };
  }
  if (detected?.ext === 'docx') return { kind: 'docx', pageCount: null };
  if (detected) throw unsupported(); // some other binary format (zip, image, .doc, ...)

  const kind = TEXT_EXTENSIONS[extensionOf(filename)];
  if (!kind) throw unsupported();
  if (bytes.includes(0)) throw unsupported();
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new HttpError(415, 'unsupported_encoding', 'Text files must be saved as UTF-8.');
  }
  return { kind, pageCount: null };
}
