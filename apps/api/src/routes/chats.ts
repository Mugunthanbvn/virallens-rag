import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { withUser } from '../db/pool.js';
import { HttpError, parse, requireUser } from '../lib/http.js';
import { AiGate, answerQuestion, startQuestion } from '../rag/ask.js';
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

function chatIdParam(req: Request): string {
  const id = z.uuid().safeParse(req.params.id);
  // A malformed id can't match any chat; answer 404 rather than letting Postgres reject it.
  if (!id.success) throw new HttpError(404, 'not_found', 'Chat not found.');
  return id.data;
}

const DOCUMENT_IDS = 'documentIds must be a list of document ids, or null for all documents.';
const documentIds = z
  .array(z.uuid({ error: DOCUMENT_IDS }), { error: DOCUMENT_IDS })
  .max(500, { error: DOCUMENT_IDS })
  .transform((ids) => [...new Set(ids)])
  .nullable();

const createBody = z.object({ documentIds: documentIds.default(null) });

const TITLE = 'The title must be 1 to 200 characters.';
const patchBody = z.object({
  documentIds: documentIds.optional(),
  title: z
    .string({ error: TITLE })
    .transform((t) => t.replace(/\s+/g, ' ').trim())
    .pipe(z.string().min(1, { error: TITLE }).max(200, { error: TITLE }))
    .optional(),
});

const messageBody = z.object({
  text: z.string({ error: 'text must be a string.' }).default(''),
  mode: z.enum(['ask', 'summarise'], { error: "mode must be 'ask' or 'summarise'." }).default('ask'),
  documentId: z.unknown().optional(),
});

chatsRouter.get('/chats', async (req, res) => {
  const userId = requireUser(req);
  res.json({ chats: await withUser(userId, (db) => listChats(db)) });
});

chatsRouter.post('/chats', async (req, res) => {
  const userId = requireUser(req);
  const { documentIds } = parse(createBody, req.body ?? {});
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
  const body = parse(patchBody, req.body ?? {});
  const changes: { documentIds?: string[] | null; title?: string } = {};
  if (body.documentIds !== undefined) changes.documentIds = body.documentIds;
  if (body.title !== undefined) changes.title = body.title;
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
  const { text, mode, documentId: rawDocumentId } = parse(messageBody, req.body ?? {});
  if (text.length > config.limits.maxQuestionChars) {
    throw new HttpError(400, 'too_long', `Questions can be at most ${config.limits.maxQuestionChars} characters.`);
  }
  let documentId: string | undefined;
  if (mode === 'summarise') {
    documentId = parse(z.uuid({ error: 'documentId is required to summarise.' }), rawDocumentId);
  } else if (!text.trim()) {
    throw new HttpError(400, 'bad_request', 'Please type a question.');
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
