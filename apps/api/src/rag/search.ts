import pgvector from 'pgvector/pg';
import type { Db } from '../db/pool.js';
import type { NotSearched, Passage } from './types.js';

export const RRF_K = 60;
export const PER_LIST = 40;
export const KEEP = 20;
export const SUMMARY_MAX_CHUNKS = 60;

/**
 * Reciprocal rank fusion: each list gives 1 / (k + rank) to each item (rank from 1), and an
 * item's score is the sum over lists. Ties keep first-seen order (Array.sort is stable).
 */
export function rrfMerge<T>(lists: T[][], keyOf: (t: T) => string, k = RRF_K, limit = KEEP): T[] {
  const scores = new Map<string, { item: T; score: number }>();
  for (const list of lists) {
    list.forEach((item, i) => {
      const key = keyOf(item);
      const entry = scores.get(key) ?? { item, score: 0 };
      entry.score += 1 / (k + i + 1);
      scores.set(key, entry);
    });
  }
  return [...scores.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((e) => e.item);
}

// Only chunks of a document's LIVE version: the join on live_version_id is what keeps old
// versions out of answers. Row-level security already limits rows to the user; the explicit
// user_id filter is a second lock on the same door.
const COLUMNS = `c.id::text AS chunk_id, c.document_id, c.version_id, d.name AS document_name,
  v.version_no, c.label, c.body, c.kind, c.page_start, c.page_end`;
const LIVE_CHUNKS = `FROM chunks c
  JOIN documents d ON d.id = c.document_id AND d.live_version_id = c.version_id
  JOIN document_versions v ON v.id = c.version_id
  WHERE c.user_id = $1 AND c.document_id = ANY($2::uuid[])`;

type Row = {
  chunk_id: string;
  document_id: string;
  version_id: string;
  document_name: string;
  version_no: number;
  label: string;
  body: string;
  kind: 'text' | 'table';
  page_start: number | null;
  page_end: number | null;
};

function toPassage(r: Row): Passage {
  return {
    chunkId: r.chunk_id,
    documentId: r.document_id,
    versionId: r.version_id,
    documentName: r.document_name,
    versionNo: r.version_no,
    label: r.label,
    body: r.body,
    kind: r.kind,
    pageStart: r.page_start,
    pageEnd: r.page_end,
  };
}

export async function vectorSearch(db: Db, userId: string, documentIds: string[], embedding: number[]) {
  const { rows } = await db.query<Row>(
    `SELECT ${COLUMNS} ${LIVE_CHUNKS} AND c.embedding IS NOT NULL
     ORDER BY c.embedding <=> $3::vector, c.id LIMIT ${PER_LIST}`,
    [userId, documentIds, pgvector.toSql(embedding)],
  );
  return rows.map(toPassage);
}

// Any word may match (OR), and ts_rank_cd puts passages with more of the words first.
// websearch_to_tsquery would AND every word, stop words included, so plain questions
// rarely matched. A query with no words gives NULL, which matches nothing.
const ANY_WORD = `NULLIF(replace(plainto_tsquery('simple', $3)::text, ' & ', ' | '), '')::tsquery`;

export async function keywordSearch(db: Db, userId: string, documentIds: string[], query: string) {
  const { rows } = await db.query<Row>(
    `SELECT ${COLUMNS} ${LIVE_CHUNKS} AND c.tsv @@ ${ANY_WORD}
     ORDER BY ts_rank_cd(c.tsv, ${ANY_WORD}) DESC, c.id LIMIT ${PER_LIST}`,
    [userId, documentIds, query],
  );
  return rows.map(toPassage);
}

/** Vector and keyword search for every query, merged by reciprocal rank fusion. */
export async function hybridSearch(
  db: Db,
  userId: string,
  documentIds: string[],
  queries: { text: string; embedding: number[] }[],
): Promise<Passage[]> {
  if (documentIds.length === 0) return [];
  const lists: Passage[][] = [];
  for (const q of queries) {
    lists.push(await vectorSearch(db, userId, documentIds, q.embedding));
    lists.push(await keywordSearch(db, userId, documentIds, q.text));
  }
  return rrfMerge(lists, (p) => p.chunkId);
}

/** The first chunks of one document's live version, in reading order, for "Summarise". */
export async function loadDocumentChunks(
  db: Db,
  userId: string,
  documentId: string,
): Promise<{ passages: Passage[]; partialRead: boolean }> {
  const { rows } = await db.query<Row>(
    `SELECT ${COLUMNS} ${LIVE_CHUNKS} ORDER BY c.ord, c.id LIMIT ${SUMMARY_MAX_CHUNKS + 1}`,
    [userId, [documentId]],
  );
  return {
    passages: rows.slice(0, SUMMARY_MAX_CHUNKS).map(toPassage),
    partialRead: rows.length > SUMMARY_MAX_CHUNKS,
  };
}

/**
 * Split the documents in scope into searchable ones (they have a live version) and the
 * rest, which every answer lists as "not searched".
 */
export async function loadScope(
  db: Db,
  documentIds: string[] | null,
): Promise<{ searchable: { id: string; name: string }[]; notSearched: NotSearched[] }> {
  const { rows } = await db.query<{ id: string; name: string; live_version_id: string | null; latest_status: string | null }>(
    `SELECT d.id, d.name, d.live_version_id, lv.status AS latest_status
     FROM documents d LEFT JOIN document_versions lv ON lv.id = d.latest_version_id
     WHERE $1::uuid[] IS NULL OR d.id = ANY($1::uuid[])
     ORDER BY d.created_at, d.id`,
    [documentIds],
  );
  const searchable: { id: string; name: string }[] = [];
  const notSearched: NotSearched[] = [];
  for (const r of rows) {
    if (r.live_version_id) searchable.push({ id: r.id, name: r.name });
    else
      notSearched.push({
        documentId: r.id,
        name: r.name,
        reason: r.latest_status === 'queued' || r.latest_status === 'processing' ? 'processing' : 'failed',
      });
  }
  return { searchable, notSearched };
}
