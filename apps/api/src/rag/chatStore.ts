import type { Db } from '../db/pool.js';
import type { AnswerContent } from './types.js';

// Chat and message reads/writes. Every function takes a `db` from withUser, so row-level
// security limits it to the signed-in user's rows.

export type Chat = { id: string; title: string; documentIds: string[] | null; createdAt: string };
export type Message =
  | { id: string; role: 'user'; content: { text: string }; createdAt: string }
  | { id: string; role: 'assistant'; content: AnswerContent; createdAt: string };

type ChatRow = { id: string; title: string; document_ids: string[] | null; created_at: Date };
type MessageRow = { id: string; role: 'user' | 'assistant'; content: unknown; created_at: Date };

const CHAT_COLUMNS = 'id, title, document_ids, created_at';

export function toChat(r: ChatRow): Chat {
  return { id: r.id, title: r.title, documentIds: r.document_ids, createdAt: r.created_at.toISOString() };
}

export function toMessage(r: MessageRow): Message {
  return { id: r.id, role: r.role, content: r.content, createdAt: r.created_at.toISOString() } as Message;
}

export async function listChats(db: Db): Promise<Chat[]> {
  const { rows } = await db.query<ChatRow>(`SELECT ${CHAT_COLUMNS} FROM chats ORDER BY created_at DESC, id`);
  return rows.map(toChat);
}

export async function getChat(db: Db, chatId: string, lock = false): Promise<Chat | null> {
  const { rows } = await db.query<ChatRow>(
    `SELECT ${CHAT_COLUMNS} FROM chats WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
    [chatId],
  );
  return rows[0] ? toChat(rows[0]) : null;
}

export async function createChat(db: Db, userId: string, documentIds: string[] | null): Promise<Chat> {
  const { rows } = await db.query<ChatRow>(
    `INSERT INTO chats (user_id, document_ids) VALUES ($1, $2) RETURNING ${CHAT_COLUMNS}`,
    [userId, documentIds],
  );
  return toChat(rows[0]);
}

export async function updateChat(
  db: Db,
  chatId: string,
  changes: { documentIds?: string[] | null; title?: string },
): Promise<Chat | null> {
  const { rows } = await db.query<ChatRow>(
    `UPDATE chats SET
       document_ids = CASE WHEN $2 THEN $3::uuid[] ELSE document_ids END,
       title = COALESCE($4, title)
     WHERE id = $1 RETURNING ${CHAT_COLUMNS}`,
    [chatId, changes.documentIds !== undefined, changes.documentIds ?? null, changes.title ?? null],
  );
  return rows[0] ? toChat(rows[0]) : null;
}

export async function deleteChat(db: Db, chatId: string): Promise<boolean> {
  const { rowCount } = await db.query('DELETE FROM chats WHERE id = $1', [chatId]);
  return (rowCount ?? 0) > 0;
}

export async function listMessages(db: Db, chatId: string): Promise<Message[]> {
  const { rows } = await db.query<MessageRow>(
    // 'user' sorts after 'assistant', so DESC puts a question before its answer on a tie.
    'SELECT id, role, content, created_at FROM messages WHERE chat_id = $1 ORDER BY created_at, role DESC, id',
    [chatId],
  );
  return rows.map(toMessage);
}

/**
 * Mark answers whose cited versions are no longer live, so the UI can say "based on an older
 * version". Computed on read because a new upload can happen any time after the answer.
 */
export async function markOlderVersions(db: Db, messages: Message[]): Promise<Message[]> {
  const { rows } = await db.query<{ id: string; live_no: number | null }>(
    `SELECT d.id, v.version_no AS live_no
     FROM documents d LEFT JOIN document_versions v ON v.id = d.live_version_id`,
  );
  const liveNo = new Map(rows.map((r) => [r.id, r.live_no]));
  return messages.map((m) => {
    if (m.role !== 'assistant' || m.content.status !== 'answered') return m;
    const older = m.content.claims.some((c) => (liveNo.get(c.documentId) ?? null) !== c.versionNo);
    return { ...m, content: { ...m.content, basedOnOlderVersion: older } };
  });
}

export async function insertMessage(
  db: Db,
  userId: string,
  chatId: string,
  role: 'user' | 'assistant',
  content: unknown,
): Promise<Message> {
  const { rows } = await db.query<MessageRow>(
    `INSERT INTO messages (user_id, chat_id, role, content) VALUES ($1, $2, $3, $4)
     RETURNING id, role, content, created_at`,
    [userId, chatId, role, JSON.stringify(content)],
  );
  return toMessage(rows[0]);
}
