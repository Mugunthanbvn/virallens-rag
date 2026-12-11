import pgvector from 'pgvector/pg';
import { getProvider } from '../ai/index.js';
import { config } from '../config.js';
import { withAnon, withUser } from '../db/pool.js';
import { KIND_BY_MIME, type FileKind } from '../lib/files.js';
import type { ParsedDocument } from './blocks.js';
import { convertWithDocling, ParseError, ReaderUnavailableError } from './docling.js';
import { doclingToBlocks } from './fromDocling.js';
import { scanPdf, type PageScan } from './hiddenText.js';
import { scanDocx } from './docxHidden.js';
import { parseCsv, parseMd, parseTxt } from './plaintext.js';
import { splitBlocks, type Piece } from './split.js';

/**
 * Background processing of uploaded versions.
 *
 * 1. Claim a job in a short transaction (jobs_claim: FOR UPDATE SKIP LOCKED + a lease).
 * 2. Load the file bytes as the job's user (row-level security applies, like a request).
 * 3. Parse and embed OUTSIDE any transaction, so a slow file never blocks a delete.
 * 4. Go live in one transaction, only if this version still exists and is still the
 *    document's latest; otherwise mark it 'replaced' and store nothing.
 */

// Longer than Docling's 10-minute limit plus embedding time, so a slow job isn't
// claimed a second time while it is still running.
const LEASE = '15 minutes';
const EMBED_BATCH = 50;

export type Job = { version_id: string; user_id: string };

export async function claimJob(): Promise<Job | null> {
  const { rows } = await withAnon((db) => db.query<Job>("SELECT * FROM jobs_claim($1::interval)", [LEASE]));
  return rows[0] ?? null;
}

type Loaded = { documentId: string; docName: string; filename: string; kind: FileKind; bytes: Buffer; attempts: number };

async function loadJob(job: Job): Promise<Loaded | null> {
  return withUser(job.user_id, async (db) => {
    const { rows } = await db.query<{ document_id: string; name: string; filename: string; mime_type: string; file_bytes: Buffer; attempts: number; status: string }>(
      `SELECT v.document_id, d.name, v.filename, v.mime_type, v.file_bytes, v.attempts, v.status
       FROM document_versions v JOIN documents d ON d.id = v.document_id
       WHERE v.id = $1`,
      [job.version_id],
    );
    const r = rows[0];
    if (!r || r.status !== 'processing') return null; // deleted or replaced meanwhile
    return { documentId: r.document_id, docName: r.name, filename: r.filename, kind: KIND_BY_MIME[r.mime_type], bytes: r.file_bytes, attempts: r.attempts };
  });
}

/** Files Docling reads, each with the check that finds its hidden text first. */
const DOCLING_KINDS: Partial<Record<FileKind, { name: string; scan: (bytes: Buffer) => PageScan[] | Promise<PageScan[]> }>> = {
  pdf: { name: 'PDF', scan: scanPdf },
  docx: { name: 'Word file', scan: scanDocx },
};

/** Reads a file into blocks. Throws ParseError with a message safe to show the user. */
export async function parseFile(kind: FileKind, bytes: Buffer, filename: string): Promise<ParsedDocument> {
  if (kind === 'txt' || kind === 'md' || kind === 'csv') {
    const text = bytes.toString('utf8');
    return kind === 'txt' ? parseTxt(text) : kind === 'md' ? parseMd(text) : parseCsv(text);
  }
  const reader = DOCLING_KINDS[kind];
  if (!reader) throw new ParseError('This file type is not supported.');
  let scans: PageScan[];
  try {
    scans = await reader.scan(bytes);
  } catch {
    throw new ParseError(`This ${reader.name} could not be read. It may be damaged.`);
  }
  const result = await convertWithDocling(bytes, filename);
  return doclingToBlocks(result, scans);
}

async function embed(pieces: Piece[]): Promise<number[][]> {
  const provider = getProvider();
  const vectors: number[][] = [];
  for (let i = 0; i < pieces.length; i += EMBED_BATCH) {
    const batch = pieces.slice(i, i + EMBED_BATCH);
    const { rows } = await withAnon((db) =>
      db.query<{ ok: boolean }>('SELECT usage_global_ai_call($1) AS ok', [config.limits.globalAiCallsPerDay]),
    );
    if (!rows[0]?.ok) throw new ParseError('The service has reached its daily processing limit. Please try again tomorrow.');
    let out: number[][];
    try {
      out = await provider.embedPassages(batch.map((p) => ({ title: p.label, text: p.body })));
    } catch {
      throw new ParseError('Indexing this file failed. Please try uploading it again.');
    }
    if (out.length !== batch.length) throw new ParseError('Indexing this file failed. Please try uploading it again.');
    vectors.push(...out);
  }
  return vectors;
}

async function markFailed(job: Job, attempts: number, message: string): Promise<void> {
  await withUser(job.user_id, (db) =>
    db.query(
      `UPDATE document_versions SET status = 'failed', error = $2, lease_until = NULL
       WHERE id = $1 AND status = 'processing' AND attempts = $3`,
      [job.version_id, message, attempts],
    ),
  );
}

/** Final step: store pieces and go live, or mark 'replaced' if a newer upload exists. */
async function goLive(job: Job, loaded: Loaded, parsed: ParsedDocument, pieces: Piece[], vectors: number[][]): Promise<'ready' | 'replaced' | 'gone'> {
  return withUser(job.user_id, async (db) => {
    // Lock the document: uploads of new versions and deletes take the same lock.
    const doc = await db.query<{ latest_version_id: string | null }>(
      'SELECT latest_version_id FROM documents WHERE id = $1 FOR UPDATE',
      [loaded.documentId],
    );
    const version = await db.query<{ status: string; attempts: number }>(
      'SELECT status, attempts FROM document_versions WHERE id = $1 FOR UPDATE',
      [job.version_id],
    );
    const v = version.rows[0];
    // Gone, or another worker took over this job after our lease ran out.
    if (!doc.rowCount || !v || v.status !== 'processing' || v.attempts !== loaded.attempts) return 'gone';
    if (doc.rows[0].latest_version_id !== job.version_id) {
      await db.query("UPDATE document_versions SET status = 'replaced', lease_until = NULL WHERE id = $1", [job.version_id]);
      return 'replaced';
    }
    // One statement for all pieces: the document stays locked for as short a time as possible.
    await db.query(
      `INSERT INTO chunks (user_id, document_id, version_id, ord, label, body, kind, page_start, page_end, embedding)
       SELECT $1::uuid, $2::uuid, $3::uuid, t.ord, t.label, t.body, t.kind, t.page_start, t.page_end, t.embedding
       FROM unnest($4::int[], $5::text[], $6::text[], $7::text[], $8::int[], $9::int[], $10::vector[])
         AS t(ord, label, body, kind, page_start, page_end, embedding)`,
      [
        job.user_id,
        loaded.documentId,
        job.version_id,
        pieces.map((_, i) => i),
        pieces.map((p) => p.label),
        pieces.map((p) => p.body),
        pieces.map((p) => p.kind),
        pieces.map((p) => p.pageStart),
        pieces.map((p) => p.pageEnd),
        vectors.map((v) => pgvector.toSql(v)),
      ],
    );
    await db.query(
      `UPDATE document_versions SET status = 'ready', error = NULL, lease_until = NULL, page_count = $2, notices = $3::jsonb
       WHERE id = $1`,
      [job.version_id, parsed.pageCount, JSON.stringify(parsed.notices)],
    );
    await db.query('UPDATE documents SET live_version_id = $2 WHERE id = $1', [loaded.documentId, job.version_id]);
    return 'ready';
  });
}

/**
 * Processes one claimed job. Exported for tests, which split claim and processing to
 * simulate a newer upload arriving while an older one is being read.
 */
export async function processJob(job: Job): Promise<'ready' | 'replaced' | 'failed' | 'gone' | 'retry'> {
  const loaded = await loadJob(job);
  if (!loaded) return 'gone';
  let parsed: ParsedDocument;
  let pieces: Piece[];
  let vectors: number[][];
  try {
    parsed = await parseFile(loaded.kind, loaded.bytes, loaded.filename);
    pieces = splitBlocks(loaded.docName, parsed.blocks);
    if (!pieces.length) throw new ParseError('No readable text was found in this file.');
    vectors = await embed(pieces);
  } catch (err) {
    if (err instanceof ReaderUnavailableError && loaded.attempts < 3) {
      // Leave it claimed with a short lease, so jobs_claim picks it up again in a minute.
      await withUser(job.user_id, (db) =>
        db.query(
          "UPDATE document_versions SET lease_until = now() + interval '1 minute' WHERE id = $1 AND status = 'processing' AND attempts = $2",
          [job.version_id, loaded.attempts],
        ),
      );
      return 'retry';
    }
    // Only plain-language messages reach the user; never a stack trace or document text.
    const message = err instanceof ParseError ? err.message : 'This file could not be processed. Please try uploading it again.';
    if (!(err instanceof ParseError)) console.error('worker: job failed', job.version_id, err instanceof Error ? err.name : 'unknown');
    await markFailed(job, loaded.attempts, message);
    return 'failed';
  }
  return goLive(job, loaded, parsed, pieces, vectors);
}

/** Claims and processes one job. Returns false when the queue is empty. */
export async function processNextJob(): Promise<boolean> {
  const job = await claimJob();
  if (!job) return false;
  const outcome = await processJob(job);
  console.log(`worker: version ${job.version_id} ${outcome}`); // IDs only, never content
  return true;
}

let running = false;

export function startWorker(): void {
  if (running) return;
  running = true;
  const tick = async () => {
    if (!running) return;
    let busy = false;
    try {
      busy = await processNextJob();
    } catch (err) {
      console.error('worker: error', err instanceof Error ? err.name : 'unknown');
    }
    if (running) setTimeout(tick, busy ? 0 : 1000);
  };
  setTimeout(tick, 1000);
}

export function stopWorker(): void {
  running = false;
}
