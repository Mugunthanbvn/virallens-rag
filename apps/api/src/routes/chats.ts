import { Router, type Request, type Response } from 'express';
import { config } from '../config.js';
import { withUser } from '../db/pool.js';
import { HttpError, requireUser } from '../lib/http.js';
import { AiGate, answerQuestion, startQuestion, type AskMode } from '../rag/ask.js';
import {
  createChat,
  deleteChat,
  getChat,
  listChats,
  listMessages,
  markOlderVersions,
  updateChat,
} from '../rag/chatStore.js';

export const chatsRouter = Router();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function bad(message: string): HttpError {
  return new HttpError(400, 'bad_request', message);
}

function chatIdParam(req: Request): string {
  const id = String(req.params.id);
  // A malformed id can't match any chat; answer 404 rather than letting Postgres reject it.
  if (!UUID.test(id)) throw new HttpError(404, 'not_found', 'Chat not found.');
  return id;
}

function parseDocumentIds(v: unknown): string[] | null {
  if (v === null) return null;
  if (!Array.isArray(v) || v.length > 500 || !v.every((x) => typeof x === 'string' && UUID.test(x))) {
    throw bad('documentIds must be a list of document ids, or null for all documents.');
  }
  return [...new Set(v as string[])];
}

chatsRouter.get('/chats', async (req, res) => {
  const userId = requireUser(req);
  res.json({ chats: await withUser(userId, (db) => listChats(db)) });
});

chatsRouter.post('/chats', async (req, res) => {
  const userId = requireUser(req);
  const body = (req.body ?? {}) as { documentIds?: unknown };
  const documentIds = body.documentIds === undefined ? null : parseDocumentIds(body.documentIds);
  res.status(201).json({ chat: await withUser(userId, (db) => createChat(db, userId, documentIds)) });
});

chatsRouter.get('/chats/:id', async (req, res) => {
  const userId = requireUser(req);
  const chatId = chatIdParam(req);
  const result = await withUser(userId, async (db) => {
    const chat = await getChat(db, chatId);
    if (!chat) return null;
    return { chat, messages: await markOlderVersions(db, await listMessages(db, chatId)) };
  });
  if (!result) throw new HttpError(404, 'not_found', 'Chat not found.');
  res.json(result);
});

chatsRouter.patch('/chats/:id', async (req, res) => {
  const userId = requireUser(req);
  const chatId = chatIdParam(req);
  const body = (req.body ?? {}) as { documentIds?: unknown; title?: unknown };
  const changes: { documentIds?: string[] | null; title?: string } = {};
  if (body.documentIds !== undefined) changes.documentIds = parseDocumentIds(body.documentIds);
  if (body.title !== undefined) {
    const title = typeof body.title === 'string' ? body.title.replace(/\s+/g, ' ').trim() : '';
    if (!title || title.length > 200) throw bad('The title must be 1 to 200 characters.');
    changes.title = title;
  }
  const chat = await withUser(userId, (db) => updateChat(db, chatId, changes));
  if (!chat) throw new HttpError(404, 'not_found', 'Chat not found.');
  res.json({ chat });
});

chatsRouter.delete('/chats/:id', async (req, res) => {
  const userId = requireUser(req);
  const chatId = chatIdParam(req);
  if (!(await withUser(userId, (db) => deleteChat(db, chatId)))) {
    throw new HttpError(404, 'not_found', 'Chat not found.');
  }
  res.status(204).end();
});

/**
 * Ask a question. Validation and limits answer with plain HTTP errors; after that the reply
 * is NDJSON: user_message, stage lines, then done (the saved answer) or error.
 * The answer is only sent once it has been checked and saved (plan.md "Showing answers").
 */
chatsRouter.post('/chats/:id/messages', async (req: Request, res: Response) => {
  const userId = requireUser(req);
  const chatId = chatIdParam(req);
  const body = (req.body ?? {}) as { text?: unknown; mode?: unknown; documentId?: unknown };

  if (body.mode !== undefined && body.mode !== 'ask' && body.mode !== 'summarise') {
    throw bad("mode must be 'ask' or 'summarise'.");
  }
  const mode: AskMode = body.mode === 'summarise' ? 'summarise' : 'ask';
  if (body.text !== undefined && typeof body.text !== 'string') throw bad('text must be a string.');
  const text = typeof body.text === 'string' ? body.text : '';
  if (text.length > config.limits.maxQuestionChars) {
    throw new HttpError(400, 'too_long', `Questions can be at most ${config.limits.maxQuestionChars} characters.`);
  }
  let documentId: string | undefined;
  if (mode === 'summarise') {
    if (typeof body.documentId !== 'string' || !UUID.test(body.documentId)) throw bad('documentId is required to summarise.');
    documentId = body.documentId;
  } else if (!text.trim()) {
    throw bad('Please type a question.');
  }

  const gate = new AiGate();
  const started = await startQuestion(userId, chatId, { text, mode, documentId }, gate);

  res.status(200);
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  // If the browser goes away we still finish and save the answer; writes just stop.
  res.on('error', () => {});
  const send = (line: unknown) => {
    if (!res.writableEnded && !res.destroyed) res.write(`${JSON.stringify(line)}\n`);
  };

  send({ type: 'user_message', message: started.userMessage });
  try {
    const message = await answerQuestion({
      userId,
      chatId,
      chatDocumentIds: started.chat.documentIds,
      question: started.question,
      history: started.history,
      mode,
      documentId,
      documentName: started.documentName,
      gate,
      onStage: (stage) => send({ type: 'stage', stage }),
    });
    send({ type: 'done', message });
  } catch (err) {
    if (err instanceof HttpError) {
      send({ type: 'error', error: { code: err.code, message: err.message } });
    } else {
      // Type only: never log the question or anything from the documents.
      console.error('answer failed:', err instanceof Error ? err.name : 'unknown');
      send({ type: 'error', error: { code: 'internal', message: 'Something went wrong. Please try again.' } });
    }
  }
  res.end();
});
