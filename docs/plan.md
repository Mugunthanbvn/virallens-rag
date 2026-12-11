# Build plan

Read [requirements.md](requirements.md) first. This plan covers what to build, in what order, and what we already know. No application code exists yet.

**The product in one sentence:** it answers only what it can prove, shows the exact spot on the page each claim came from, and says so when it can't find proof.

## Decisions

| Topic | Decision | Why |
|---|---|---|
| Showing answers | Show an answer only after it has been checked. Show progress steps while the user waits | A wrong answer is worse than no answer. Streaming would show claims that later disappear |
| Failed claims | Drop them, and tell the user how many were removed | A partial answer is fine if the user knows it is partial |
| New versions | The old version stops being used as soon as the new upload is accepted | No answer may come from an old version. The document can't be searched until the new version is ready |
| Deleting | Delete the file, text, vectors and every past answer that quoted it, in one transaction | Answers contain document content, so "gone" has to include them |
| RAG framework | None. Our own pipeline | Privacy, versions, deletion and checking are the hard parts, and frameworks leave them to us. LlamaIndex.TS is archived and `@langchain/community` is deprecated |
| AI provider | Gemini for answers and embeddings, through one file | One key. Switching provider stays easy |
| Database | Postgres with pgvector, holding files, text and vectors | One place to secure, and one delete removes everything |
| Scanned pages | OCR first, Gemini only when OCR is unsure or the page has a table | Most scans don't need a paid call |

The decision to defend hardest in the video: checking every claim against the page before showing it.

## How it works

### 1. Upload

Supported files: PDF, DOCX, TXT, MD and CSV, up to 25 MB.

- Read PDFs with LiteParse, which runs locally and returns text, tables and positions. Run it in pool mode with a timeout, so a bad file can't hang the server.
- For pages without usable text, run LiteParse's built-in Tesseract OCR. Send the page image to Gemini only when OCR confidence is low or the page has a table. Test a few scans to set the cutoff.
- Read DOCX with `mammoth`, keeping headings and tables.
- Leave out text that isn't visible on the page (white on white, tiny or transparent), and tell the user which pages had it.
- If the name looks like an existing document (`policy_v2.pdf` and `policy.pdf`), ask whether it is a new version before indexing it.
- If a new version fails to process, offer "go back to the previous version" or "upload again". Never switch back silently.

### 2. Index

- Split by structure: headings, paragraphs and table rows, at about 350 tokens per chunk. Never split a table row.
- Start every chunk with the document name and section heading. Repeat the table header in every chunk of a table.
- Store the position of each piece of text, so a quote can be highlighted on the page.
- Create embeddings with `gemini-embedding-2` at 768 dimensions. Create a Postgres full-text index on the same text.
- Don't add an approximate vector index. Each user's data is small, and an exact search never misses a match.

### 3. Ask

1. **Plan.** Rewrite follow-ups as standalone questions and produce a few search queries. Skip this call for the first question in a chat. Never reuse answers based on replaced documents.
2. **Search.** Run vector and keyword search, merge them with reciprocal rank fusion, and keep about 20 chunks. For "summarise this", load the whole document if it fits a size limit. Otherwise say that only part of it was read.
3. **Answer.** Gemini returns JSON: a list of claims, each with a passage ID and an exact quote, plus what is missing.
4. **Check quotes in code.** Ignoring whitespace and table separators, each quote must appear in its passage. Drop any claim left without a valid quote.
5. **Check claims with a second call.** Send the claims and images of the cited pages. This call doesn't see the first call's reasoning. A missing or unclear verdict counts as a fail. If the call itself fails, show an error instead of the answer.
6. **Save.** Before saving, confirm that the cited versions are still current. If one was deleted or replaced while the answer was being written, discard the answer.

If nothing survives, say the answer wasn't found and list the closest passages.

### 4. Show

- Each claim has a source marker. Clicking it opens the page image with the quote highlighted.
- For files without pages, show the passage with the quote highlighted.
- If documents disagree, show both statements with their sources.
- Show answers as plain text. Don't render links or images from model output, because a hostile document could use them to leak data.

## Privacy and security

- **Row-level security** on every table with user data. User requests run in a transaction that switches to a restricted role and sets the user ID. If the ID isn't set, no rows come back.
- **Sign-in:** email and password, `scrypt` hashes, and an HTTP-only session cookie. Store only a hash of the session token.
- **Cross-site requests:** use same-site cookies and require a custom header on every change.
- **Untrusted documents:** the model has no tools, passages are passed as data, and every claim still has to pass the checks.
- **Gemini storage:** set `store: false` on every call.
- **Logs:** never log document text, questions or answers.
- **Limits:** cap sign-in attempts, daily questions, and Gemini-read pages per user. Anyone can sign up and spend our credit.

## Data model

| Table | Holds |
|---|---|
| `users`, `sessions` | Accounts and hashed session tokens |
| `documents` | A document's identity, and `live_version_id` (empty while a new version is processing) |
| `document_versions` | File bytes, status, error, page count, hidden-text notices |
| `chunks` | Text, heading, pages, positions, embedding, full-text index |
| `chats`, `messages` | Conversations. Answers are stored as JSON |
| `message_sources` | Which document versions each answer used. Drives deletion and "based on an older version" labels |
| `usage` | Daily counts for limits |

Search reads only chunks whose version is the document's `live_version_id`. Use composite foreign keys that include `user_id`, because foreign key checks bypass row-level security.

Processing jobs are `document_versions` rows claimed with `FOR UPDATE SKIP LOCKED`, so no queue service is needed. A job whose lock has expired can be picked up again, up to three times.

## Stack and layout

- `apps/web`: Next.js and Tailwind. It forwards `/api` to Express, so cookies stay on one site.
- `apps/api`: Express, the processing worker and the RAG pipeline.
- `docker compose up --build` starts Postgres, the API and the web app.
- Node 22 or later, npm workspaces, and the latest stable packages.

## What we already know

**Tested (LiteParse 2.23.3, on PDFs we generated):**

- It read ruled, borderless and wrapped tables correctly, including empty cells, and kept two-column text in order.
- When a table continues on the next page, it treats the first row there as the header. Carry the previous header over when the column count and positions match, and keep that first row as data.
- It returns white and 1-point text as normal text. With `extractTextMetadata: true`, each text item includes `fillColor` and `fontSize`, which is enough to find it. White text on a dark table header is legitimate, so check the background first.

**From the `@google/genai` 3.9.0 README and types (not yet called with a real key):**

- Use the Interactions API for new code. `generateContent` is the legacy API.
- Model: `gemini-4-hydrogen`, the one used in the SDK's examples. Confirm that the key can use it.
- `temperature` is deprecated. Use `thinking_level`.

```ts
const result = await ai.interactions.create({
  model: 'gemini-4-hydrogen',
  store: false,
  system_instruction: '...',
  input: [
    { type: 'text', text: '...' },
    { type: 'image', data: base64Png, mime_type: 'image/png' },
  ],
  response_format: { type: 'text', mime_type: 'application/json', schema: jsonSchema },
  generation_config: { thinking_level: 'low' },
});
result.output_text;
```

**From third-party sources, so confirm before relying on it:**

- `gemini-embedding-2` merges a plain list of strings into one vector. Wrap each text in its own content object, and check that the number of vectors matches the number of texts.
- It expects the task in the text instead of a `taskType` setting. Confirm the exact prefixes.
- We don't know whether shortened vectors are normalised, so normalise them ourselves.
- Model prices and free-tier limits differ between sources. Measure the real cost per question.

**Free tier:** Google's [terms](https://ai.google.dev/gemini/terms) allow it to use free-tier content to improve its products, including human review. Use a key with billing enabled for real documents, and say this in the README.

**Not tested yet:** Tesseract quality, its confidence scores, and whether it needs to download language data.

## Build order

Commit after each step. Each step is done when its check passes.

1. **Foundation:** workspaces, Docker Compose, schema, `CLAUDE.md`. *Check: one command starts all three services.*
2. **Accounts and privacy:** sign-up, sign-in, row-level security. *Check: tests prove that one user can't read another's rows, even by ID.*
3. **Upload and parsing:** all file types, continued tables, hidden text, OCR. *Check: tests pass on generated PDFs covering each case above.*
4. **Versions and deletion.** *Check: tests prove that old text is never retrieved, and that deletion leaves no rows behind, including past answers.*
5. **Search and answers:** search, answer, both checks. *Check: tests use a fake AI provider and cover invented quotes, failed checks and documents deleted mid-answer.*
6. **Interface:** documents, chat, page viewer with highlights. *Check: the full flow works in a browser, including on a phone-sized screen.*
7. **Evaluation:** about 30 questions over real PDFs, including unanswerable ones, numbers from tables, replaced versions and a document containing hidden instructions. *Check: correct, wrong and refused counts are in the README, failures included.*
8. **Submission:** README, AI setup notes, demo script and, if time allows, a live link.

If time runs short, cut the live link first, then CSV and DOCX support. Don't cut the checks, the privacy tests or the evaluation.

## What we are leaving out

| Feature | Why |
|---|---|
| Sharing and teams | Adds ways for private documents to leak |
| Excel and PowerPoint | Users described PDFs. Excel sheets can be exported to CSV |
| Password reset and email checks | Needs an email service. Must be added before a real launch |
| Reading charts | Values read from charts are unreliable, and wrong answers are worse than none |

## Biggest risks

- The second check is also an AI model, so it can be wrong. The evaluation has to measure how often.
- A wrong value in someone's document will be quoted faithfully. We prove where a claim came from, not that it's true.
- Text used for indexing, answering and checking goes to Google.
- Search can miss a passage, so "not found" doesn't prove that the answer isn't there. The wording shown to users must say so.
- Removing one claim can change what the rest of an answer means.

## Where the AI was wrong

Keep adding real examples here during the build. The submission needs one.

- **Scanned pages:** the AI's first plan sent every scanned page to Gemini. The developer questioned the cost and asked why OCR wasn't used. The plan now uses free local OCR first and pays only for difficult pages.

## Still to decide

- Whether the Gemini key has billing enabled.
- Whether to deploy a live link, and where.
- The exact submission deadline.
- The first four rows of the decisions table are the working defaults. Change them here first if you disagree.

## Starting a new session

1. Read this file and `requirements.md`.
2. Set `GEMINI_API_KEY` as an environment secret. Never commit it or paste it into a chat.
3. Check that Docker is available. If it isn't, run Postgres with pgvector directly for tests, and check the Docker Compose command on another machine before submitting.
4. Start at step 1 of the build order.
