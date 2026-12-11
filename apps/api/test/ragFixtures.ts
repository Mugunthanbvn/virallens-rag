// Test data for the answer pipeline: users, documents, versions and chunks inserted directly
// as the owner (the worker isn't needed), plus helpers to read the prompts the fake AI sees.
import pgvector from 'pgvector/pg';
import { fakeEmbed } from '../src/ai/fake.js';
import { ownerQuery } from './helpers.js';

export type ChunkSpec = { body: string; label?: string; kind?: 'text' | 'table'; page?: number };

export async function makeUser(email: string): Promise<string> {
  const rows = await ownerQuery("SELECT auth_create_user($1, 'not-a-real-hash', 100000) AS id", [email]);
  return rows[0].id;
}

async function addChunks(userId: string, documentId: string, versionId: string, name: string, chunks: ChunkSpec[]) {
  for (const [i, c] of chunks.entries()) {
    const label = c.label ?? `${name} > Section ${i + 1}`;
    await ownerQuery(
      `INSERT INTO chunks (user_id, document_id, version_id, ord, label, body, kind, page_start, page_end, embedding)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, $9::vector)`,
      [userId, documentId, versionId, i, label, c.body, c.kind ?? 'text', c.page ?? null, pgvector.toSql(fakeEmbed(`${label} ${c.body}`))],
    );
  }
}

async function addVersion(userId: string, documentId: string, versionNo: number, status: string): Promise<string> {
  const rows = await ownerQuery(
    `INSERT INTO document_versions (user_id, document_id, version_no, filename, mime_type, size_bytes, file_bytes, status)
     VALUES ($1, $2, $3, 'file.txt', 'text/plain', 1, '\\x00'::bytea, $4) RETURNING id`,
    [userId, documentId, versionNo, status],
  );
  return rows[0].id;
}

/** A document with one version. Only a 'ready' version becomes live. */
export async function makeDocument(
  userId: string,
  name: string,
  chunks: ChunkSpec[],
  status: 'ready' | 'queued' | 'processing' | 'failed' = 'ready',
): Promise<{ documentId: string; versionId: string }> {
  const [doc] = await ownerQuery('INSERT INTO documents (user_id, name) VALUES ($1, $2) RETURNING id', [userId, name]);
  const versionId = await addVersion(userId, doc.id, 1, status);
  await ownerQuery('UPDATE documents SET latest_version_id = $2, live_version_id = $3 WHERE id = $1', [
    doc.id,
    versionId,
    status === 'ready' ? versionId : null,
  ]);
  if (status === 'ready') await addChunks(userId, doc.id, versionId, name, chunks);
  return { documentId: doc.id, versionId };
}

/** Upload-and-process a new version in one go: it becomes live, the old one is no longer used. */
export async function replaceVersion(userId: string, documentId: string, name: string, chunks: ChunkSpec[]): Promise<string> {
  const [{ n }] = await ownerQuery('SELECT max(version_no) + 1 AS n FROM document_versions WHERE document_id = $1', [documentId]);
  const versionId = await addVersion(userId, documentId, n, 'ready');
  await addChunks(userId, documentId, versionId, name, chunks);
  await ownerQuery('UPDATE documents SET latest_version_id = $2, live_version_id = $2 WHERE id = $1', [documentId, versionId]);
  return versionId;
}

export async function makeChat(userId: string, documentIds: string[] | null = null): Promise<string> {
  const [chat] = await ownerQuery('INSERT INTO chats (user_id, document_ids) VALUES ($1, $2) RETURNING id', [userId, documentIds]);
  return chat.id;
}

/** The passages in an answer prompt, by id. */
export function passagesIn(prompt: string): Map<string, { body: string; document: string }> {
  const out = new Map<string, { body: string; document: string }>();
  for (const m of prompt.matchAll(/<passage id="(P\d+)" document="([^"]*)"[^>]*>\n([\s\S]*?)\n<\/passage>/g)) {
    out.set(m[1], { document: m[2], body: m[3] });
  }
  return out;
}

/** The id of the passage whose body contains `needle`. */
export function idOf(prompt: string, needle: string): string {
  for (const [id, p] of passagesIn(prompt)) if (p.body.includes(needle)) return id;
  throw new Error(`no passage contains "${needle}"`);
}
