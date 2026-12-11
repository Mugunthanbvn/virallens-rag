import { getProvider } from '../ai/index.js';
import type { AIProvider, GenerateJsonArgs } from '../ai/provider.js';
import { config } from '../config.js';
import { withAnon, withUser } from '../db/pool.js';
import { HttpError } from '../lib/http.js';
import { getChat, insertMessage, listMessages, type Chat, type Message } from './chatStore.js';
import {
  ANSWER_SCHEMA,
  answerPrompt,
  answerSystem,
  newNonce,
  PLAN_SCHEMA,
  planPrompt,
  planSystem,
  summariseQuestion,
  wrapPassages,
} from './prompts.js';
import { checkReply, ReplyFormatError } from './quoteCheck.js';
import { hybridSearch, loadDocumentChunks, loadScope } from './search.js';
import { emptyAnswer, type AnswerContent, type Claim, type Closest, type Passage, type Stage } from './types.js';

export const MESSAGES = {
  busy: 'The service has reached its daily limit. Please try again tomorrow.',
  dailyLimit: "You've reached today's question limit. Please try again tomorrow.",
  sourcesChanged: 'A document changed while I was answering. Please ask again.',
  aiError: "I couldn't get an answer from the AI service. Please try again.",
  noDocuments: 'None of the selected documents can be searched yet.',
  docNotReady: "This document can't be read yet.",
  nothingMatched: "Nothing in the searched documents matched this question.",
  notFound: "I couldn't find this in the parts of your documents that were searched.",
};

/**
 * Global daily AI cap (many sign-ups could get around per-user limits). Every AI call is
 * preceded by one counted check. The first check is made before the reply starts streaming,
 * so a busy service can answer with a plain 503; that check pays for the first call.
 */
export class AiGate {
  private prepaid = false;

  private async check(): Promise<void> {
    const ok = await withAnon(async (db) => {
      const { rows } = await db.query<{ ok: boolean }>('SELECT usage_global_ai_call($1) AS ok', [
        config.limits.globalAiCallsPerDay,
      ]);
      return rows[0].ok;
    });
    if (!ok) throw new HttpError(503, 'busy', MESSAGES.busy);
  }

  async reserve(): Promise<void> {
    await this.check();
    this.prepaid = true;
  }

  async beforeCall(): Promise<void> {
    if (this.prepaid) {
      this.prepaid = false;
      return;
    }
    await this.check();
  }
}

/** An AI call failed or replied with something unusable. Saved as an 'error' answer. */
class AiFailure extends Error {}

async function callAi<T>(gate: AiGate, purpose: string, fn: () => Promise<T>): Promise<T> {
  await gate.beforeCall(); // busy is not an AI failure: it propagates as HttpError
  try {
    return await fn();
  } catch (err) {
    // Log the type only: provider errors can echo the prompt, which holds document text.
    console.error(`ai call failed (${purpose}): ${err instanceof Error ? err.name : 'unknown'}`);
    throw new AiFailure(purpose);
  }
}

export type HistoryTurn = { question: string; claims: string[] };

function historyFrom(messages: Message[]): HistoryTurn[] {
  const turns: HistoryTurn[] = [];
  for (const m of messages) {
    if (m.role === 'user') turns.push({ question: m.content.text, claims: [] });
    else if (turns.length && m.content.status === 'answered') {
      turns[turns.length - 1].claims = m.content.claims.map((c) => c.text);
    }
  }
  return turns.slice(-3);
}

function titleFrom(text: string): string {
  return Array.from(text.replace(/\s+/g, ' ').trim()).slice(0, 60).join('') || 'New chat';
}

export type AskMode = 'ask' | 'summarise';

export type StartedQuestion = {
  chat: Chat;
  userMessage: Message;
  history: HistoryTurn[];
  question: string;
  documentName: string | null;
};

/**
 * Everything that must happen before the reply starts streaming, in one transaction:
 * check the chat (and the document to summarise), count the question against the user's
 * daily cap and the global AI cap, save the user's message and set the title on the first
 * question. Any refusal rolls the whole thing back and becomes a plain HTTP error.
 */
export async function startQuestion(
  userId: string,
  chatId: string,
  input: { text: string; mode: AskMode; documentId?: string },
  gate: AiGate,
): Promise<StartedQuestion> {
  return withUser(userId, async (db) => {
    const chat = await getChat(db, chatId, true);
    if (!chat) throw new HttpError(404, 'not_found', 'Chat not found.');

    let documentName: string | null = null;
    if (input.mode === 'summarise') {
      const { rows } = await db.query<{ name: string }>('SELECT name FROM documents WHERE id = $1', [input.documentId]);
      if (!rows[0]) throw new HttpError(404, 'not_found', 'Document not found.');
      documentName = rows[0].name;
    }
    const text = input.text.trim() || `Summarise ${documentName}`;

    const { rows } = await db.query<{ questions: number }>(
      `INSERT INTO usage (user_id, day, questions) VALUES ($1, current_date, 1)
       ON CONFLICT (user_id, day) DO UPDATE SET questions = usage.questions + 1
       RETURNING questions`,
      [userId],
    );
    if (rows[0].questions > config.limits.questionsPerDay) {
      throw new HttpError(429, 'daily_limit', MESSAGES.dailyLimit);
    }
    await gate.reserve();

    const previous = await listMessages(db, chatId);
    const userMessage = await insertMessage(db, userId, chatId, 'user', { text });
    if (previous.length === 0) {
      await db.query('UPDATE chats SET title = $2 WHERE id = $1', [chatId, titleFrom(text)]);
    }
    return { chat, userMessage, history: historyFrom(previous), question: text, documentName };
  });
}

export type AnswerArgs = {
  userId: string;
  chatId: string;
  chatDocumentIds: string[] | null;
  question: string;
  history: HistoryTurn[];
  mode: AskMode;
  documentId?: string;
  documentName?: string | null;
  gate: AiGate;
  onStage?: (stage: Stage) => void;
};

/**
 * Plan step: turn a follow-up into a standalone question plus search queries. The rewrite
 * lives only in this request; it is never stored.
 */
async function plan(
  provider: AIProvider,
  gate: AiGate,
  history: HistoryTurn[],
  question: string,
): Promise<{ question: string; queries: string[] }> {
  const nonce = newNonce();
  const reply = await callAi(gate, 'plan', () =>
    provider.generateJson<unknown>({
      system: planSystem(nonce),
      prompt: planPrompt(history, question, nonce),
      schema: PLAN_SCHEMA,
      purpose: 'plan',
    }),
  );
  const r = (reply ?? {}) as { question?: unknown; queries?: unknown };
  const standalone =
    typeof r.question === 'string' && r.question.trim() ? r.question.trim().slice(0, config.limits.maxQuestionChars) : question;
  const queries = Array.isArray(r.queries)
    ? r.queries.filter((q): q is string => typeof q === 'string' && q.trim() !== '').map((q) => q.trim().slice(0, 300))
    : [];
  return { question: standalone, queries: [...new Set([standalone, ...queries.slice(0, 3)])] };
}

function toClosest(p: Passage): Closest {
  const body = p.body.trim();
  return {
    chunkId: p.chunkId,
    documentName: p.documentName,
    pageStart: p.pageStart,
    snippet: body.length > 300 ? `${body.slice(0, 299)}…` : body,
  };
}

/** Runs the answer pipeline after the user's message is saved. Returns the saved answer. */
export async function answerQuestion(a: AnswerArgs): Promise<Message> {
  const provider = await getProvider();
  const stage = a.onStage ?? (() => {});
  const scopeIds = a.mode === 'summarise' ? [a.documentId!] : a.chatDocumentIds;
  const scope = await withUser(a.userId, (db) => loadScope(db, scopeIds));
  const searchableIds = scope.searchable.map((d) => d.id);

  const content: AnswerContent = emptyAnswer('not_found');
  content.notSearched = scope.notSearched;

  if (searchableIds.length === 0) {
    content.missing = a.mode === 'summarise' ? MESSAGES.docNotReady : MESSAGES.noDocuments;
    stage('saving');
    return saveAnswer(a.userId, a.chatId, content, []);
  }

  let passages: Passage[];
  let question = a.question;
  try {
    if (a.mode === 'summarise') {
      stage('searching');
      const loaded = await withUser(a.userId, (db) => loadDocumentChunks(db, a.userId, a.documentId!));
      passages = loaded.passages;
      content.partialRead = loaded.partialRead;
      question = summariseQuestion(a.documentName ?? scope.searchable[0].name);
    } else {
      let queries = [question];
      if (a.history.length > 0) {
        stage('planning');
        ({ question, queries } = await plan(provider, a.gate, a.history, question));
      }
      stage('searching');
      const embedded: { text: string; embedding: number[] }[] = [];
      for (const q of queries) {
        embedded.push({ text: q, embedding: await callAi(a.gate, 'embed', () => provider.embedQuery(q)) });
      }
      passages = await withUser(a.userId, (db) => hybridSearch(db, a.userId, searchableIds, embedded));
    }

    if (passages.length === 0) {
      content.missing = MESSAGES.nothingMatched;
      stage('saving');
      return saveAnswer(a.userId, a.chatId, content, []);
    }

    stage('answering');
    const numbered = passages.map((passage, i) => ({ id: `P${i + 1}`, passage }));
    const byId = new Map(numbered.map((n) => [n.id, n.passage]));
    const nonce = newNonce();
    const args: GenerateJsonArgs = {
      system: answerSystem(nonce),
      prompt: answerPrompt(question, wrapPassages(numbered, nonce)),
      schema: ANSWER_SCHEMA,
      purpose: a.mode === 'summarise' ? 'summarise' : 'answer',
    };
    const reply = await callAi(a.gate, args.purpose, () => provider.generateJson<unknown>(args));

    stage('checking');
    let checked;
    try {
      checked = checkReply(reply, byId);
    } catch (err) {
      if (err instanceof ReplyFormatError) throw new AiFailure('reply');
      throw err;
    }
    content.claims = checked.claims.map((c): Claim => {
      const p = byId.get(c.passageId)!;
      return {
        text: c.text,
        quote: c.quote,
        chunkId: p.chunkId,
        documentId: p.documentId,
        documentName: p.documentName,
        versionNo: p.versionNo,
        pageStart: p.pageStart,
        pageEnd: p.pageEnd,
      };
    });
    content.droppedCount = checked.droppedCount;
    content.missing = checked.missing;
    if (content.claims.length > 0) {
      content.status = 'answered';
    } else {
      content.missing ??= MESSAGES.notFound;
      content.closest = passages.slice(0, 3).map(toClosest);
    }
  } catch (err) {
    if (!(err instanceof AiFailure)) throw err;
    // Never a partial answer: the whole reply becomes a plain error message.
    const failed = emptyAnswer('error');
    failed.errorMessage = MESSAGES.aiError;
    stage('saving');
    return saveAnswer(a.userId, a.chatId, failed, []);
  }

  stage('saving');
  return saveAnswer(a.userId, a.chatId, content, passages);
}

/**
 * Save the answer, but only if every version shown to the AI is still its document's live
 * version. FOR SHARE makes a concurrent new upload or delete wait for this transaction (it
 * then finds this answer through message_sources and blanks it), or makes us wait for it and
 * see its change. If anything changed, the answer is discarded: no answer from an old or
 * deleted version may be saved.
 */
async function saveAnswer(userId: string, chatId: string, content: AnswerContent, shown: Passage[]): Promise<Message> {
  const versions = new Map(shown.map((p) => [p.versionId, p.documentId]));
  return withUser(userId, async (db) => {
    if (!(await getChat(db, chatId))) throw new HttpError(404, 'not_found', 'This chat was deleted.');
    if (versions.size > 0) {
      const { rows } = await db.query<{ id: string; live_version_id: string | null }>(
        'SELECT id, live_version_id FROM documents WHERE id = ANY($1::uuid[]) FOR SHARE',
        [[...new Set(versions.values())]],
      );
      const live = new Map(rows.map((r) => [r.id, r.live_version_id]));
      for (const [versionId, documentId] of versions) {
        if (live.get(documentId) !== versionId) throw new HttpError(409, 'sources_changed', MESSAGES.sourcesChanged);
      }
      const locked = await db.query('SELECT id FROM document_versions WHERE id = ANY($1::uuid[]) FOR SHARE', [
        [...versions.keys()],
      ]);
      if (locked.rowCount !== versions.size) throw new HttpError(409, 'sources_changed', MESSAGES.sourcesChanged);
    }
    const message = await insertMessage(db, userId, chatId, 'assistant', content);
    if (versions.size > 0) {
      // Every version shown to the AI, not only cited ones: the closest passages and the
      // "missing" text come from them too, and deleting any of them must blank this answer.
      await db.query(
        'INSERT INTO message_sources (message_id, version_id, user_id) SELECT $1, unnest($2::uuid[]), $3',
        [message.id, [...versions.keys()], userId],
      );
    }
    return message;
  });
}
