import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';

const require = createRequire(import.meta.url);
const pdfjsDir = dirname(require.resolve('pdfjs-dist/package.json'));
// pdfjs needs the standard font files to measure text in PDFs that don't embed fonts.
const standardFontDataUrl = pathToFileURL(join(pdfjsDir, 'standard_fonts') + '/').href;

export { pdfjs };
export type PdfDocument = Awaited<ReturnType<typeof pdfjs.getDocument>['promise']>;

export class PdfCheckError extends Error {
  constructor(public reason: 'password' | 'broken') {
    super(reason);
  }
}

/** Opens a PDF with pdfjs. Throws PdfCheckError for password-protected or unreadable files. */
export async function openPdf(bytes: Buffer | Uint8Array): Promise<PdfDocument> {
  // pdfjs takes ownership of the buffer it is given, so pass a copy.
  const data = new Uint8Array(bytes);
  const task = pdfjs.getDocument({
    data,
    verbosity: 0,
    isEvalSupported: false, // never compile code from a PDF's fonts
    disableFontFace: true,
    useSystemFonts: false,
    standardFontDataUrl,
  });
  try {
    return await task.promise;
  } catch (err) {
    const name = (err as { name?: string })?.name;
    if (name === 'PasswordException') throw new PdfCheckError('password');
    throw new PdfCheckError('broken');
  }
}

/** Page count of a PDF, or PdfCheckError. */
export async function pdfPageCount(bytes: Buffer): Promise<number> {
  const doc = await openPdf(bytes);
  try {
    return doc.numPages;
  } finally {
    await closePdf(doc);
  }
}

/** Frees the worker-side memory pdfjs holds for a document. */
export async function closePdf(doc: PdfDocument): Promise<void> {
  await doc.loadingTask.destroy().catch(() => {});
}
