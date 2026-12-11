import { config } from '../config.js';

/** The parts of Docling's JSON (DoclingDocument) that we read. */
export type DoclingRef = { $ref: string };
export type DoclingProv = {
  page_no: number;
  bbox: { l: number; t: number; r: number; b: number; coord_origin?: string };
};
export type DoclingNode = {
  self_ref: string;
  children?: DoclingRef[];
  content_layer?: string; // 'body' | 'furniture' | ...
  label: string;
  prov?: DoclingProv[];
};
export type DoclingText = DoclingNode & { text: string; level?: number };
export type DoclingTableCell = {
  text: string;
  column_header?: boolean;
  row_header?: boolean;
  start_row_offset_idx: number;
  start_col_offset_idx: number;
};
export type DoclingTable = DoclingNode & {
  captions?: DoclingRef[];
  data: { num_rows: number; num_cols: number; grid: DoclingTableCell[][] };
};
export type DoclingDoc = {
  body: DoclingNode;
  groups: DoclingNode[];
  texts: DoclingText[];
  pictures: DoclingNode[];
  tables: DoclingTable[];
  pages: Record<string, { page_no: number; size: { width: number; height: number } }>;
};
export type DoclingConfidence = {
  pages?: Record<string, { ocr_score?: number | null }> | null;
} | null;
export type DoclingResult = {
  status: string; // 'success' | 'partial_success' | 'failure' | ...
  document: { json_content: DoclingDoc | null };
  confidence?: DoclingConfidence;
};

/** Thrown with a message that is safe to show the user (no document text, no internals). */
export class ParseError extends Error {}

/** Docling itself is down: worth retrying later rather than failing the upload. */
export class ReaderUnavailableError extends ParseError {}

const TIMEOUT_MS = 10 * 60 * 1000;

/**
 * Converts a PDF or DOCX with docling-serve. Uses the async API (submit, poll, fetch) so a
 * long conversion never depends on one HTTP connection staying open for ten minutes.
 */
export async function convertWithDocling(bytes: Buffer, filename: string): Promise<DoclingResult> {
  const form = new FormData();
  form.append('files', new Blob([new Uint8Array(bytes)]), filename);
  form.append('to_formats', 'json');
  form.append('do_ocr', 'true');
  form.append('table_mode', 'accurate');
  form.append('image_export_mode', 'placeholder');
  form.append('include_images', 'false');
  form.append('document_timeout', String(TIMEOUT_MS / 1000));
  form.append('abort_on_error', 'false');

  const deadline = Date.now() + TIMEOUT_MS;
  const base = config.doclingUrl.replace(/\/$/, '');
  const unavailable = () => new ReaderUnavailableError('The document reader is not available right now. Please try again later.');
  let submitted: Response;
  try {
    submitted = await fetch(`${base}/v1/convert/file/async`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(60_000),
    });
  } catch {
    throw unavailable(); // network error or timeout
  }
  // 5xx (and 429, busy) is Docling's problem: retry later. Any other 4xx is this file's.
  if (submitted.status >= 500 || submitted.status === 429) throw unavailable();
  if (!submitted.ok) throw new ParseError('This file could not be read. It may be damaged.');
  let taskId: string;
  try {
    taskId = ((await submitted.json()) as { task_id: string }).task_id;
  } catch {
    throw unavailable();
  }

  for (;;) {
    if (Date.now() > deadline) {
      throw new ParseError('Reading this file took longer than 10 minutes, so it was stopped.');
    }
    await new Promise((r) => setTimeout(r, 1000));
    let status: string;
    try {
      const res = await fetch(`${base}/v1/status/poll/${encodeURIComponent(taskId)}`, {
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(`docling poll ${res.status}`);
      status = ((await res.json()) as { task_status: string }).task_status;
    } catch {
      continue; // transient; the deadline still applies
    }
    if (status === 'success') break;
    if (status === 'failure') throw new ParseError('This file could not be read. It may be damaged.');
  }

  const res = await fetch(`${base}/v1/result/${encodeURIComponent(taskId)}`, {
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new ParseError('This file could not be read. It may be damaged.');
  const result = (await res.json()) as DoclingResult;
  if (!result.document?.json_content || !['success', 'partial_success'].includes(result.status)) {
    throw new ParseError('This file could not be read. It may be damaged.');
  }
  return result;
}

export async function doclingReachable(): Promise<boolean> {
  try {
    const res = await fetch(`${config.doclingUrl.replace(/\/$/, '')}/health`, {
      signal: AbortSignal.timeout(2000),
    });
    return res.ok;
  } catch {
    return false;
  }
}
