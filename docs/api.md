# API contract

The web app calls these through `/api` on its own origin (Next.js rewrites `/api/*` to Express), so cookies stay on one site.

**Every request that changes something** (POST, PATCH, DELETE) must send the header `X-Requested-With: fetch`. Requests without it get `403`.

**Errors** always look like `{ "error": { "code": "snake_case", "message": "Plain sentence for the user." } }`.

Errors any JSON request can get: `400 invalid_json` (body is not valid JSON), `413 too_large` (JSON body over 100 KB), `400 bad_request` (a field is missing or has the wrong type or length; the message names the problem). A malformed id in the path answers `404 not_found`, as if it did not exist.

**Auth:** an HTTP-only cookie named `sid` (SameSite=Lax). No session means `401`.

## Auth

| Method and path | Body | Reply |
|---|---|---|
| `POST /api/auth/signup` | `{ email, password }` (password ≥ 10 chars) | `201 { user: { id, email } }`, sets cookie. `400 invalid_input`, `400 weak_password`, `409 email_taken`, `429 too_many_attempts` (too many sign-ups from one address in 15 minutes), `503 signups_closed` (global daily cap) |
| `POST /api/auth/login` | `{ email, password }` | `200 { user }`, sets cookie. `400 invalid_input`, `401 bad_credentials`, `429 too_many_attempts` |
| `POST /api/auth/logout` | | `204` |
| `GET /api/auth/me` | | `200 { user }` or `401` |
| `DELETE /api/account` | | `204`. Deletes the user and everything they own |

## Documents

`Document` shape:

```ts
type Document = {
  id: string;
  name: string;
  createdAt: string;
  // The version used for answers. null while a new version is processing or after a failure.
  live: Version | null;
  // The newest upload. Same as live when nothing is pending.
  latest: Version;
  // True when latest failed and an older ready version exists to go back to.
  canRollback: boolean;
};
type Version = {
  id: string;
  versionNo: number;
  filename: string;
  status: 'queued' | 'processing' | 'ready' | 'failed' | 'replaced';
  error: string | null;
  pageCount: number | null;
  notices: Notice[];
  createdAt: string;
};
type Notice = { kind: 'hidden_text' | 'ocr_unclear' | 'chart_not_read' | 'partial'; pages: number[]; message: string };
```

| Method and path | Body | Reply |
|---|---|---|
| `GET /api/documents` | | `200 { documents: Document[] }` newest first |
| `GET /api/documents/similar?filename=x.pdf` | | `200 { matches: { id, name }[] }` existing documents whose name looks like this file (for "Is this a new version of …?") |
| `POST /api/documents` | multipart, field `file` | `201 { document }`. New document, version 1 queued. `413 too_large`, `415 unsupported_type`, `429 daily_limit` |
| `POST /api/documents/:id/versions` | multipart, field `file` | `201 { document }`. New version queued; the old one stops being used at once |
| `POST /api/documents/:id/rollback` | | `200 { document }`. Only when `canRollback`: makes the newest older ready version live again and deletes the failed one |
| `DELETE /api/documents/:id` | | `204`. Removes file, text, vectors, all versions, and blanks every answer that used them |
| `GET /api/documents/:id/text` | | `200 { document: { id, name, versionNo, pageCount }, sections: Section[], partial }`. The live version's text in reading order (see below). `404 not_found`, `409 not_ready` while there is no live version |
| `GET /api/chunks/:chunkId` | | `200 { chunk: { id, documentId, documentName, versionNo, label, body, pageStart, pageEnd, isLive } }` |

Supported files: PDF, DOCX, TXT, MD, CSV. Max 25 MB, max 300 pages.

`Section` shape, for `GET /api/documents/:id/text`:

```ts
type Section = {
  chunkId: string;
  label: string; // "Document name > Heading > Subheading" or "Document name > Page N"
  kind: 'text' | 'table';
  body: string; // plain text; the sentence repeated from the previous piece is removed
  pageStart: number | null;
  pageEnd: number | null;
};
```

At most 2000 sections are returned; `partial` is true when the document has more.

## Chats

```ts
type Chat = { id: string; title: string; documentIds: string[] | null; createdAt: string }; // null = all documents
type Message =
  | { id: string; role: 'user'; content: { text: string }; createdAt: string }
  | { id: string; role: 'assistant'; content: AnswerContent; createdAt: string };

type AnswerContent = {
  status: 'answered' | 'not_found' | 'error' | 'removed';
  claims: Claim[];            // empty unless answered
  droppedCount: number;       // claims removed by the quote check
  missing: string | null;     // plain text under a "Not found" label; never has numbers
  closest: Closest[];         // shown when not_found
  notSearched: { documentId: string; name: string; reason: 'processing' | 'failed' }[];
  partialRead: boolean;       // summary read only part of a long document
  basedOnOlderVersion: boolean; // set when read later if a cited version is no longer live
  errorMessage: string | null;
};
type Claim = {
  text: string;               // the claim, plain text
  quote: string;              // exact words from the chunk body
  chunkId: string;
  documentId: string;
  documentName: string;
  versionNo: number;
  pageStart: number | null;
  pageEnd: number | null;
};
type Closest = { chunkId: string; documentName: string; pageStart: number | null; snippet: string };
```

A removed answer has `status: 'removed'` and every other field empty. The UI shows "This answer was removed because its source document was deleted."

| Method and path | Body | Reply |
|---|---|---|
| `GET /api/chats` | | `200 { chats: Chat[] }` newest first |
| `POST /api/chats` | `{ documentIds?: string[] \| null }` | `201 { chat }` |
| `GET /api/chats/:id` | | `200 { chat, messages: Message[] }` oldest first |
| `PATCH /api/chats/:id` | `{ documentIds?: string[] \| null, title?: string }` | `200 { chat }` |
| `DELETE /api/chats/:id` | | `204` |
| `POST /api/chats/:id/messages` | `{ text: string, mode?: 'ask' \| 'summarise', documentId?: string }` | Streams NDJSON (`Content-Type: application/x-ndjson`), one JSON object per line (below) |

Stream lines:

```ts
{ type: 'user_message', message: Message }      // first line
{ type: 'stage', stage: 'planning' | 'searching' | 'answering' | 'checking' | 'saving' }
{ type: 'done', message: Message }               // the saved assistant message
{ type: 'error', error: { code, message } }      // instead of done
```

`mode: 'summarise'` with `documentId` summarises that one document (the "Summarise" button). The chat title is set from the first question (the user's own words, cut to 60 chars).

Limits: question ≤ 2000 chars (`400 too_long`), daily question cap per user (`429 daily_limit`), global daily AI cap (`503 busy`). An empty question, an unknown `mode`, or `summarise` without a valid `documentId` is `400 bad_request`.
