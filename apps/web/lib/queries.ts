import type { QueryClient } from '@tanstack/react-query';
import type { Chat, Chunk, Document, Message } from './api';

/** Query keys for server data, in one place so invalidation can't miss one. */
export const keys = {
  me: ['me'] as const,
  documents: ['documents'] as const,
  chats: ['chats'] as const,
  /** Every open-chat query (`chat(id)`). */
  allChats: ['chat'] as const,
  chat: (chatId: string | null) => ['chat', chatId] as const,
  allChunks: ['chunk'] as const,
  chunk: (chunkId: string) => ['chunk', chunkId] as const,
  // The live version is part of the key, so a new version or a rollback loads fresh text.
  documentText: (documentId: string, liveVersionId: string | null) =>
    ['document-text', documentId, liveVersionId] as const,
};

export type ChatData = { chat: Chat; messages: Message[] };
export type DocumentsData = { documents: Document[] };
export type ChatsData = { chats: Chat[] };

const chunkOf = (documentId: string) => (q: { state: { data: unknown } }) =>
  (q.state.data as Chunk | undefined)?.documentId === documentId;

/**
 * After a document is deleted, so its text can't show again from the cache:
 * - its text and passages are cleared (a passage still on screen reloads, and the API says it's gone);
 * - chats are reloaded, since the server has blanked the answers that used it. Chats not on
 *   screen are dropped rather than kept, so an old answer can't flash up when one is reopened.
 */
export function forgetDocument(qc: QueryClient, documentId: string) {
  qc.setQueryData<DocumentsData>(keys.documents, (d) => d && { documents: d.documents.filter((x) => x.id !== documentId) });
  void qc.resetQueries({ queryKey: ['document-text', documentId] });
  void qc.resetQueries({ queryKey: keys.allChunks, predicate: chunkOf(documentId) });
  qc.removeQueries({ queryKey: keys.allChats, predicate: (q) => q.getObserversCount() === 0 });
  void qc.invalidateQueries({ queryKey: keys.allChats });
  void qc.invalidateQueries({ queryKey: keys.chats });
}

/** After a document's live version changes: its passages' "is live" flag may be out of date. */
export function documentVersionChanged(qc: QueryClient, documentId: string) {
  void qc.invalidateQueries({ queryKey: keys.allChunks, predicate: chunkOf(documentId) });
}
