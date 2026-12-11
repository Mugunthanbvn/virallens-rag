import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { config } from '../config.js';
import { withUser, type Db } from '../db/pool.js';
import { blankAnswersForVersions, deleteDocument, loadDocuments } from '../lib/documents.js';
import { removeOverlaps, type Section } from '../lib/documentText.js';
import { checkUpload, cleanFilename, MIME } from '../lib/files.js';
import { HttpError, requireUser } from '../lib/http.js';
import { namesLookAlike, stripExtension } from '../lib/names.js';

export const documentsRouter = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  // Browsers send the file name as raw UTF-8 bytes without saying so; read it as UTF-8.
  defParamCharset: 'utf8',
  limits: { fileSize: config.limits.maxFileBytes, files: 1, fields: 5 },
}).single('file');

/** Runs multer and turns its errors into our error shape. */
function receiveFile(req: Request, res: Response, next: NextFunction) {
  // Check sign-in before reading a 25 MB body.
  if (!req.userId) return next(new HttpError(401, 'unauthenticated', 'Please sign in.'));
  upload(req, res, (err: unknown) => {
    if (!err) return next();
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      return next(new HttpError(413, 'too_large', 'This file is larger than 25 MB.'));
    }
    if (err instanceof multer.MulterError) return next(new HttpError(400, 'bad_upload', 'Upload one file in the "file" field.'));
    next(err);
  });
}

/** Another user's document must look exactly like a missing one. */
const notFound = () => new HttpError(404, 'not_found', 'Document not found.');

function docId(req: Request): string {
  const id = z.uuid().safeParse(req.params.id);
  if (!id.success) throw notFound();
  return id.data;
}

async function countUpload(db: Db, userId: string): Promise<void> {
  const { rows } = await db.query<{ uploads: number }>(
    `INSERT INTO usage (user_id, day, uploads) VALUES ($1, current_date, 1)
     ON CONFLICT (user_id, day) DO UPDATE SET uploads = usage.uploads + 1
     RETURNING uploads`,
    [userId],
  );
  if (rows[0].uploads > config.limits.uploadsPerDay) {
    // Throwing rolls the transaction back, so a refused upload isn't counted.
    throw new HttpError(429, 'daily_limit', `You can upload ${config.limits.uploadsPerDay} files a day. Please try again tomorrow.`);
  }
}

async function readUpload(req: Request) {
  if (!req.file) throw new HttpError(400, 'no_file', 'Choose a file to upload.');
  const filename = cleanFilename(req.file.originalname);
  const { kind } = await checkUpload(req.file.buffer, filename);
  return { filename, kind, bytes: req.file.buffer };
}

async function insertVersion(db: Db, userId: string, documentId: string, versionNo: number, file: Awaited<ReturnType<typeof readUpload>>) {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO document_versions (user_id, document_id, version_no, filename, mime_type, size_bytes, file_bytes, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'queued') RETURNING id`,
    [userId, documentId, versionNo, file.filename, MIME[file.kind], file.bytes.length, file.bytes],
  );
  return rows[0].id;
}

documentsRouter.get('/documents', async (req, res) => {
  const userId = requireUser(req);
  const documents = await withUser(userId, (db) => loadDocuments(db));
  res.json({ documents });
});

documentsRouter.get('/documents/similar', async (req, res) => {
  const userId = requireUser(req);
  const filename = typeof req.query.filename === 'string' ? req.query.filename.slice(0, 300) : '';
  if (!filename) return void res.json({ matches: [] });
  const { rows } = await withUser(userId, (db) =>
    db.query<{ id: string; name: string }>('SELECT id, name FROM documents ORDER BY created_at DESC'),
  );
  const matches = rows.filter((d) => namesLookAlike(d.name, filename)).map((d) => ({ id: d.id, name: d.name }));
  res.json({ matches });
});

documentsRouter.post('/documents', receiveFile, async (req, res) => {
  const userId = requireUser(req);
  const file = await readUpload(req);
  const document = await withUser(userId, async (db) => {
    await countUpload(db, userId);
    const { rows } = await db.query<{ id: string }>('INSERT INTO documents (user_id, name) VALUES ($1, $2) RETURNING id', [
      userId,
      stripExtension(file.filename) || file.filename,
    ]);
    const documentId = rows[0].id;
    const versionId = await insertVersion(db, userId, documentId, 1, file);
    await db.query('UPDATE documents SET latest_version_id = $2 WHERE id = $1', [documentId, versionId]);
    return (await loadDocuments(db, [documentId]))[0];
  });
  res.status(201).json({ document });
});

documentsRouter.post('/documents/:id/versions', receiveFile, async (req, res) => {
  const userId = requireUser(req);
  const documentId = docId(req);
  const file = await readUpload(req);
  const document = await withUser(userId, async (db) => {
    // Lock the document so this can't interleave with the worker going live or a delete.
    const doc = await db.query('SELECT id FROM documents WHERE id = $1 FOR UPDATE', [documentId]);
    if (!doc.rowCount) throw notFound();
    await countUpload(db, userId);
    const { rows } = await db.query<{ n: number }>(
      'SELECT COALESCE(MAX(version_no), 0) + 1 AS n FROM document_versions WHERE document_id = $1',
      [documentId],
    );
    const versionId = await insertVersion(db, userId, documentId, rows[0].n, file);
    // The old version stops answering now, not when the new one is ready.
    await db.query('UPDATE documents SET latest_version_id = $2, live_version_id = NULL WHERE id = $1', [documentId, versionId]);
    // Older uploads still waiting in the queue will never be used: skip them.
    await db.query(
      "UPDATE document_versions SET status = 'replaced', lease_until = NULL WHERE document_id = $1 AND id <> $2 AND status = 'queued'",
      [documentId, versionId],
    );
    return (await loadDocuments(db, [documentId]))[0];
  });
  res.status(201).json({ document });
});

documentsRouter.post('/documents/:id/rollback', async (req, res) => {
  const userId = requireUser(req);
  const documentId = docId(req);
  const document = await withUser(userId, async (db) => {
    const doc = await db.query<{ latest_version_id: string | null }>(
      'SELECT latest_version_id FROM documents WHERE id = $1 FOR UPDATE',
      [documentId],
    );
    if (!doc.rowCount) throw notFound();
    const latest = await db.query<{ id: string; status: string; version_no: number }>(
      'SELECT id, status, version_no FROM document_versions WHERE id = $1',
      [doc.rows[0].latest_version_id],
    );
    const failed = latest.rows[0];
    const previous = failed?.status === 'failed'
      ? await db.query<{ id: string }>(
          `SELECT id FROM document_versions WHERE document_id = $1 AND status = 'ready' AND version_no < $2
           ORDER BY version_no DESC LIMIT 1`,
          [documentId, failed.version_no],
        )
      : null;
    if (!failed || !previous?.rows[0]) {
      throw new HttpError(409, 'cannot_rollback', 'There is no earlier ready version to go back to.');
    }
    const target = previous.rows[0].id;
    await db.query('UPDATE documents SET live_version_id = $2, latest_version_id = $2 WHERE id = $1', [documentId, target]);
    // Delete the failed upload (and any other newer versions that never went live).
    const newer = await db.query<{ id: string }>(
      'SELECT id FROM document_versions WHERE document_id = $1 AND version_no > (SELECT version_no FROM document_versions WHERE id = $2)',
      [documentId, target],
    );
    const ids = newer.rows.map((r) => r.id);
    await blankAnswersForVersions(db, ids);
    await db.query('DELETE FROM document_versions WHERE id = ANY($1::uuid[])', [ids]);
    return (await loadDocuments(db, [documentId]))[0];
  });
  res.json({ document });
});

documentsRouter.delete('/documents/:id', async (req, res) => {
  const userId = requireUser(req);
  const documentId = docId(req);
  // A concurrent answer save can add a message_sources link between our blanking and the
  // delete; the NO ACTION foreign key then fails the delete. Retry, which blanks it too.
  for (let attempt = 1; ; attempt++) {
    try {
      const found = await withUser(userId, (db) => deleteDocument(db, documentId));
      if (!found) throw notFound();
      break;
    } catch (err) {
      if ((err as { code?: string }).code === '23503' && attempt < 3) continue;
      throw err;
    }
  }
  res.status(204).end();
});

/** Most sections one "View document" returns. A 300-page PDF is usually well under this. */
export const VIEW_MAX_SECTIONS = 2000;

/** The live version's text, as the app read it, in reading order. Never an older version. */
documentsRouter.get('/documents/:id/text', async (req, res) => {
  const userId = requireUser(req);
  const documentId = docId(req);
  const body = await withUser(userId, async (db) => {
    const doc = await db.query<{ name: string; live_version_id: string | null; version_no: number | null; page_count: number | null }>(
      `SELECT d.name, d.live_version_id, v.version_no, v.page_count
       FROM documents d LEFT JOIN document_versions v ON v.id = d.live_version_id
       WHERE d.id = $1`,
      [documentId],
    );
    const d = doc.rows[0];
    if (!d) throw notFound();
    if (!d.live_version_id) throw new HttpError(409, 'not_ready', "This document can't be shown until it's ready.");
    const { rows } = await db.query<{ id: string; label: string; kind: 'text' | 'table'; body: string; page_start: number | null; page_end: number | null }>(
      `SELECT id::text AS id, label, kind, body, page_start, page_end FROM chunks
       WHERE user_id = $1 AND document_id = $2 AND version_id = $3
       ORDER BY ord, id LIMIT ${VIEW_MAX_SECTIONS + 1}`,
      [userId, documentId, d.live_version_id],
    );
    const sections: Section[] = rows.slice(0, VIEW_MAX_SECTIONS).map((r) => ({
      chunkId: r.id,
      label: r.label,
      kind: r.kind,
      body: r.body,
      pageStart: r.page_start,
      pageEnd: r.page_end,
    }));
    return {
      document: { id: documentId, name: d.name, versionNo: d.version_no!, pageCount: d.page_count },
      sections: removeOverlaps(sections),
      partial: rows.length > VIEW_MAX_SECTIONS,
    };
  });
  res.json(body);
});

documentsRouter.get('/chunks/:chunkId', async (req, res) => {
  const userId = requireUser(req);
  const chunkId = String(req.params.chunkId);
  if (!/^\d{1,18}$/.test(chunkId)) throw new HttpError(404, 'not_found', 'Passage not found.');
  const { rows } = await withUser(userId, (db) =>
    db.query<{ id: string; document_id: string; document_name: string; version_no: number; label: string; body: string; page_start: number | null; page_end: number | null; is_live: boolean }>(
      `SELECT c.id::text AS id, c.document_id, d.name AS document_name, v.version_no, c.label, c.body,
              c.page_start, c.page_end, (d.live_version_id IS NOT DISTINCT FROM c.version_id) AS is_live
       FROM chunks c
       JOIN documents d ON d.id = c.document_id
       JOIN document_versions v ON v.id = c.version_id
       WHERE c.id = $1`,
      [chunkId],
    ),
  );
  const c = rows[0];
  if (!c) throw new HttpError(404, 'not_found', 'Passage not found.');
  res.json({
    chunk: {
      id: c.id,
      documentId: c.document_id,
      documentName: c.document_name,
      versionNo: c.version_no,
      label: c.label,
      body: c.body,
      pageStart: c.page_start,
      pageEnd: c.page_end,
      isLive: !!c.is_live,
    },
  });
});
