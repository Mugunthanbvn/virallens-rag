import type { Db } from '../db/pool.js';

/** Shapes from docs/api.md. */
export type Notice = { kind: 'hidden_text' | 'ocr_unclear' | 'chart_not_read' | 'partial'; pages: number[]; message: string };
export type Version = {
  id: string;
  versionNo: number;
  filename: string;
  status: 'queued' | 'processing' | 'ready' | 'failed' | 'replaced';
  error: string | null;
  pageCount: number | null;
  notices: Notice[];
  createdAt: string;
};
export type DocumentDto = {
  id: string;
  name: string;
  createdAt: string;
  live: Version | null;
  latest: Version;
  canRollback: boolean;
};

/** An answer whose source was deleted keeps nothing but this note (AnswerContent in api.md). */
export const REMOVED_ANSWER = {
  status: 'removed',
  claims: [],
  droppedCount: 0,
  missing: null,
  closest: [],
  notSearched: [],
  partialRead: false,
  basedOnOlderVersion: false,
  errorMessage: null,
} as const;

// Never select file_bytes here: lists must not pull whole files into memory.
const VERSION_COLUMNS = 'id, document_id, version_no, filename, status, error, page_count, notices, created_at';

type VersionRow = {
  id: string;
  document_id: string;
  version_no: number;
  filename: string;
  status: Version['status'];
  error: string | null;
  page_count: number | null;
  notices: Notice[];
  created_at: Date;
};

function toVersion(r: VersionRow): Version {
  return {
    id: r.id,
    versionNo: r.version_no,
    filename: r.filename,
    status: r.status,
    error: r.error,
    pageCount: r.page_count,
    notices: r.notices ?? [],
    createdAt: r.created_at.toISOString(),
  };
}

/** Loads documents (all, or the given ids) as API shapes, newest first. RLS limits to the user. */
export async function loadDocuments(db: Db, ids?: string[]): Promise<DocumentDto[]> {
  const docs = await db.query<{ id: string; name: string; created_at: Date; live_version_id: string | null; latest_version_id: string | null; can_rollback: boolean }>(
    `SELECT d.id, d.name, d.created_at, d.live_version_id, d.latest_version_id,
            (lv.status = 'failed' AND EXISTS (
               SELECT 1 FROM document_versions o
               WHERE o.document_id = d.id AND o.status = 'ready' AND o.version_no < lv.version_no
            )) AS can_rollback
     FROM documents d
     LEFT JOIN document_versions lv ON lv.id = d.latest_version_id
     WHERE ($1::uuid[] IS NULL OR d.id = ANY($1::uuid[]))
     ORDER BY d.created_at DESC, d.id`,
    [ids ?? null],
  );
  if (!docs.rows.length) return [];
  const versionIds = docs.rows.flatMap((d) => [d.live_version_id, d.latest_version_id]).filter((x): x is string => !!x);
  const versions = await db.query<VersionRow>(
    `SELECT ${VERSION_COLUMNS} FROM document_versions WHERE id = ANY($1::uuid[])`,
    [versionIds],
  );
  const byId = new Map(versions.rows.map((v) => [v.id, toVersion(v)]));
  const out: DocumentDto[] = [];
  for (const d of docs.rows) {
    const latest = d.latest_version_id ? byId.get(d.latest_version_id) : undefined;
    if (!latest) continue; // only possible mid-transaction; never shown
    out.push({
      id: d.id,
      name: d.name,
      createdAt: d.created_at.toISOString(),
      live: d.live_version_id ? (byId.get(d.live_version_id) ?? null) : null,
      latest,
      canRollback: !!d.can_rollback,
    });
  }
  return out;
}

/**
 * Blanks every answer that was given using any of these versions, and removes the links.
 * Must run in the same transaction as the delete: message_sources has a NO ACTION foreign
 * key to document_versions, so a link saved concurrently makes the delete fail loudly
 * instead of leaving an answer that quotes deleted text.
 */
export async function blankAnswersForVersions(db: Db, versionIds: string[]): Promise<number> {
  if (!versionIds.length) return 0;
  const updated = await db.query(
    `UPDATE messages SET content = $2::jsonb
     WHERE role = 'assistant'
       AND id IN (SELECT message_id FROM message_sources WHERE version_id = ANY($1::uuid[]))`,
    [versionIds, JSON.stringify(REMOVED_ANSWER)],
  );
  await db.query('DELETE FROM message_sources WHERE version_id = ANY($1::uuid[])', [versionIds]);
  return updated.rowCount ?? 0;
}

/** Deletes a document, its versions, chunks and every answer that used it. False if not found. */
export async function deleteDocument(db: Db, documentId: string): Promise<boolean> {
  const doc = await db.query('SELECT id FROM documents WHERE id = $1 FOR UPDATE', [documentId]);
  if (!doc.rowCount) return false;
  const versions = await db.query<{ id: string }>('SELECT id FROM document_versions WHERE document_id = $1', [documentId]);
  await blankAnswersForVersions(db, versions.rows.map((v) => v.id));
  await db.query('DELETE FROM documents WHERE id = $1', [documentId]); // cascades to versions and chunks
  return true;
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
