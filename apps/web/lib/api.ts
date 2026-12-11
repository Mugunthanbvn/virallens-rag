// Typed client for the API described in docs/api.md.
// All calls go to /api on this origin (Next.js rewrites them to Express).

import { FILE_TYPES_TEXT, MAX_FILE_MB } from './files';

export type User = { id: string; email: string };

export type NoticeKind = 'hidden_text' | 'ocr_unclear' | 'chart_not_read' | 'partial';
export type Notice = { kind: NoticeKind; pages: number[]; message: string };

export type VersionStatus = 'queued' | 'processing' | 'ready' | 'failed' | 'replaced';
export type Version = {
  id: string;
  versionNo: number;
  filename: string;
  status: VersionStatus;
  error: string | null;
  pageCount: number | null;
  notices: Notice[];
  createdAt: string;
};

export type Document = {
  id: string;
  name: string;
  createdAt: string;
  live: Version | null;
  latest: Version;
  canRollback: boolean;
};

export type Chunk = {
  id: string;
  documentId: string;
  documentName: string;
  versionNo: number;
  label: string;
  body: string;
  pageStart: number | null;
  pageEnd: number | null;
  isLive: boolean;
};

export type DocumentSection = {
  chunkId: string;
  label: string;
  kind: 'text' | 'table';
  body: string;
  pageStart: number | null;
  pageEnd: number | null;
};

export type DocumentText = {
  document: { id: string; name: string; versionNo: number; pageCount: number | null };
  sections: DocumentSection[];
  partial: boolean;
};

export type Chat = { id: string; title: string; documentIds: string[] | null; createdAt: string };

export type Claim = {
  text: string;
  quote: string;
  chunkId: string;
  documentId: string;
  documentName: string;
  versionNo: number;
  pageStart: number | null;
  pageEnd: number | null;
};
export type Closest = { chunkId: string; documentName: string; pageStart: number | null; snippet: string };

export type AnswerContent = {
  status: 'answered' | 'not_found' | 'error' | 'removed';
  claims: Claim[];
  droppedCount: number;
  missing: string | null;
  closest: Closest[];
  notSearched: { documentId: string; name: string; reason: 'processing' | 'failed' }[];
  partialRead: boolean;
  basedOnOlderVersion: boolean;
  errorMessage: string | null;
};

export type UserMessage = { id: string; role: 'user'; content: { text: string }; createdAt: string };
export type AssistantMessage = { id: string; role: 'assistant'; content: AnswerContent; createdAt: string };
export type Message = UserMessage | AssistantMessage;

export type Stage = 'planning' | 'searching' | 'answering' | 'checking' | 'saving';

export type StreamEvent =
  | { type: 'user_message'; message: Message }
  | { type: 'stage'; stage: Stage }
  | { type: 'done'; message: Message }
  | { type: 'error'; error: { code: string; message: string } };

export type SendMessageBody = { text: string; mode?: 'ask' | 'summarise'; documentId?: string };

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

type Options = {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  // Auth screens handle 401 themselves (wrong password); everything else goes to /login.
  redirectOn401?: boolean;
  signal?: AbortSignal;
};

const NETWORK_MESSAGE = "Couldn't reach the server. Check your connection and try again.";

function headersFor(method: string, json: boolean): HeadersInit {
  const h: Record<string, string> = { Accept: 'application/json' };
  // The API rejects any change without this header (cross-site request protection).
  if (method !== 'GET') h['X-Requested-With'] = 'fetch';
  if (json) h['Content-Type'] = 'application/json';
  return h;
}

function goToLogin() {
  if (typeof window !== 'undefined' && !window.location.pathname.startsWith('/login')) {
    window.location.assign('/login');
  }
}

async function toApiError(res: Response): Promise<ApiError> {
  let code = 'http_' + res.status;
  let message = defaultMessage(res.status);
  try {
    const data = (await res.json()) as { error?: { code?: string; message?: string } };
    if (data?.error?.code) code = data.error.code;
    if (data?.error?.message) message = data.error.message;
  } catch {
    // Not JSON (for example a proxy error page). Keep the default message.
  }
  return new ApiError(res.status, code, message);
}

function defaultMessage(status: number): string {
  if (status === 401) return 'Please sign in again.';
  if (status === 403) return 'That request was blocked.';
  if (status === 404) return 'That item no longer exists.';
  if (status === 413) return `That file is too large. The limit is ${MAX_FILE_MB} MB.`;
  if (status === 415) return `That file type is not supported. Use ${FILE_TYPES_TEXT}.`;
  if (status === 429) return "You've reached a limit. Please try again later.";
  if (status === 503) return 'The service is busy right now. Please try again later.';
  if (status >= 500) return 'Something went wrong on our side. Please try again.';
  return 'Something went wrong. Please try again.';
}

async function send(path: string, init: RequestInit, redirectOn401: boolean): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(path, { ...init, credentials: 'same-origin', cache: 'no-store' });
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') throw e;
    throw new ApiError(0, 'network', NETWORK_MESSAGE);
  }
  if (res.status === 401 && redirectOn401) {
    goToLogin();
    throw new ApiError(401, 'unauthorized', 'Please sign in again.');
  }
  if (!res.ok) throw await toApiError(res);
  return res;
}

async function request<T>(path: string, opts: Options = {}): Promise<T> {
  const method = opts.method ?? 'GET';
  const hasBody = opts.body !== undefined;
  const res = await send(
    path,
    {
      method,
      headers: headersFor(method, hasBody),
      body: hasBody ? JSON.stringify(opts.body) : undefined,
      signal: opts.signal,
    },
    opts.redirectOn401 ?? true,
  );
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

async function upload<T>(path: string, file: File): Promise<T> {
  const form = new FormData();
  form.append('file', file);
  const res = await send(path, { method: 'POST', headers: headersFor('POST', false), body: form }, true);
  return (await res.json()) as T;
}

const enc = encodeURIComponent;

export const api = {
  // Auth
  signup: (email: string, password: string) =>
    request<{ user: User }>('/api/auth/signup', { method: 'POST', body: { email, password }, redirectOn401: false }),
  login: (email: string, password: string) =>
    request<{ user: User }>('/api/auth/login', { method: 'POST', body: { email, password }, redirectOn401: false }),
  logout: () => request<void>('/api/auth/logout', { method: 'POST', redirectOn401: false }),
  me: (redirectOn401 = true) => request<{ user: User }>('/api/auth/me', { redirectOn401 }),
  deleteAccount: () => request<void>('/api/account', { method: 'DELETE' }),

  // Documents
  listDocuments: () => request<{ documents: Document[] }>('/api/documents'),
  similarDocuments: (filename: string) =>
    request<{ matches: { id: string; name: string }[] }>(`/api/documents/similar?filename=${enc(filename)}`),
  uploadDocument: (file: File) => upload<{ document: Document }>('/api/documents', file),
  uploadVersion: (documentId: string, file: File) =>
    upload<{ document: Document }>(`/api/documents/${enc(documentId)}/versions`, file),
  rollback: (documentId: string) =>
    request<{ document: Document }>(`/api/documents/${enc(documentId)}/rollback`, { method: 'POST' }),
  deleteDocument: (documentId: string) =>
    request<void>(`/api/documents/${enc(documentId)}`, { method: 'DELETE' }),
  getDocumentText: (documentId: string, signal?: AbortSignal) =>
    request<DocumentText>(`/api/documents/${enc(documentId)}/text`, { signal }),
  getChunk: (chunkId: string, signal?: AbortSignal) =>
    request<{ chunk: Chunk }>(`/api/chunks/${enc(chunkId)}`, { signal }),

  // Chats
  listChats: () => request<{ chats: Chat[] }>('/api/chats'),
  createChat: (documentIds: string[] | null) =>
    request<{ chat: Chat }>('/api/chats', { method: 'POST', body: { documentIds } }),
  getChat: (chatId: string) => request<{ chat: Chat; messages: Message[] }>(`/api/chats/${enc(chatId)}`),
  updateChat: (chatId: string, patch: { documentIds?: string[] | null; title?: string }) =>
    request<{ chat: Chat }>(`/api/chats/${enc(chatId)}`, { method: 'PATCH', body: patch }),
  deleteChat: (chatId: string) => request<void>(`/api/chats/${enc(chatId)}`, { method: 'DELETE' }),

  /**
   * Ask a question. The reply is NDJSON: one JSON object per line. Calls `onEvent` for each
   * line and resolves when the stream ends. Throws ApiError if the request is refused
   * (limits, validation) or the connection drops before a `done` or `error` line.
   */
  async sendMessage(chatId: string, body: SendMessageBody, onEvent: (e: StreamEvent) => void): Promise<void> {
    const res = await send(
      `/api/chats/${enc(chatId)}/messages`,
      {
        method: 'POST',
        headers: { ...headersFor('POST', true), Accept: 'application/x-ndjson' },
        body: JSON.stringify(body),
      },
      true,
    );
    if (!res.body) throw new ApiError(0, 'no_stream', NETWORK_MESSAGE);

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let finished = false;

    const handleLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let event: StreamEvent;
      try {
        event = JSON.parse(trimmed) as StreamEvent;
      } catch {
        return; // ignore a malformed line rather than breaking the whole answer
      }
      if (event.type === 'done' || event.type === 'error') finished = true;
      onEvent(event);
    };

    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf('\n')) !== -1) {
          handleLine(buffer.slice(0, nl));
          buffer = buffer.slice(nl + 1);
        }
      }
      buffer += decoder.decode();
      handleLine(buffer);
    } catch {
      // The connection dropped. That only matters if the answer hadn't finished (below).
    }
    if (!finished) throw new ApiError(0, 'stream_lost', 'The connection was lost before the answer was ready.');
  },
};

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  return 'Something went wrong. Please try again.';
}
