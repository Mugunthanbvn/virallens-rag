# Ask your documents

Upload your own documents and ask questions in plain language. **Every statement in an answer comes with the exact words from your document that prove it.** If the answer isn't in your documents, the app says so instead of guessing.

## Run it

You need Docker and a key for an AI service with an OpenAI-compatible API (Anthropic, Gemini, OpenAI, OpenRouter, Ollama and others). Switching AI is a setting: a URL, a key and model names.

```bash
cp .env.example .env        # then fill in AI_BASE_URL, AI_API_KEY, AI_MODEL and AI_EMBEDDING_*
docker compose up --build   # first run downloads the Docling image (~6.7 GB); a one-off `migrate` container sets up the database first
```

Open http://localhost:3000, sign up, upload a document and ask a question.

> **Use paid keys.** On some free tiers (Gemini's, for one) the provider may use the content you send to improve its products, including human review. That would break the privacy promise below. Free tiers are also small: Gemini's allowed `gemini-4-hydrogen` only 20 requests a day. Local models through Ollama avoid both problems: nothing leaves the machine.
>
> Answers and search are set separately, because not every service has both: Anthropic has no embeddings. The demo uses Claude (`claude-sonnet-5-5`) for answers and Gemini (`gemini-embedding-2`, 768 dimensions) for search: about 4 to 5 s per answer. For fully local testing, point both at Ollama (`embeddinggemma` for search; `qwen3:8b` for answers, copied with a 16k context because Ollama's default 4k cuts longer prompts: `printf 'FROM qwen3:8b\nPARAMETER num_ctx 16384\n' > Modelfile && ollama create qwen3-8b-16k -f Modelfile`) and set `AI_REASONING_EFFORT=none`: about 20 s per answer on an M3 Pro.

Without a key the app still runs (sign-up, uploads, reading files, search), but answers show "couldn't get an answer from the AI service".

**Tests** (no key needed; they use a fake AI): start Postgres with pgvector and Docling, then `cd apps/api && TEST_DB=virallens_test npx vitest run`. 129 tests cover privacy between users, versions, deletion, the quote check, hidden text and reading real files (3 need Docling running). The web app has `npm run lint -w apps/web`, which also blocks `dangerouslySetInnerHTML`.

## How it works

```
Upload ─► check file ─► queue ─► Docling reads it ─► remove hidden text ─► split ─► embed ─► go live
Ask    ─► (rewrite follow-up) ─► search (meaning + keywords) ─► the AI answers with quotes
       ─► code checks every quote ─► save (only if the documents are unchanged) ─► show
```

1. **Upload.** The file's real type is checked from its contents, not its name. Password-protected, broken and over-long files are refused with a clear message. The file is saved in Postgres and processed in the background.
2. **Read.** [Docling](https://github.com/docling-project/docling) reads PDFs and Word files, including tables and scanned pages (OCR). TXT, Markdown and CSV are read directly.
3. **Clean.** Hidden text (white, 1-point, off-page or invisible) is removed before anything reaches the AI, and the user is told where it was. PDFs are checked with pdf.js; Word files are checked by reading their XML for hidden, white or tiny text. Repeated headers and footers are dropped.
4. **Split.** Text is split at headings, paragraphs and table rows (about 350 tokens per piece). A table row is never cut in half, and the header row is repeated in every piece of a table. Each piece carries a label (document, section, page) that is kept apart from its text.
5. **Search.** Meaning search (embeddings, pgvector) and keyword search (Postgres full text) are merged by rank (reciprocal rank fusion). Only each document's current version is searched.
6. **Answer.** The AI gets the question and the passages, wrapped as data. It must reply with a list of claims, each with a passage ID and a word-for-word quote.
7. **Check (in code, not AI).** A claim is shown only if:
   - its quote is really in the text of the passage it names (not the label)
   - the quote is at least 4 words, or a whole table cell or row
   - a table quote comes from one row
   - every number and link in the claim appears in the quote

   Claims that fail are removed, and the user is told how many. If none survive, the user sees "not found" and the closest passages.
8. **Show.** Each claim is shown with its quote and source right under it. Clicking it opens the passage with the quoted words highlighted.

## Decisions and trade-offs

| Decision | Why | Cost |
|---|---|---|
| **Check every quote in code before showing an answer** | "A wrong answer is worse than no answer." Code can prove a quote exists; another AI call can't prove anything | Some true answers are dropped when the AI paraphrases. No streaming, so the user waits a few seconds (progress steps are shown) |
| **Show the quote under every claim** | Users can see where each answer came from, and spot a misread quote themselves | Answers look denser than a chat reply |
| **No second AI call to recheck claims** | It doubles cost and wait time, and is itself an AI that can be wrong | A real quote can still be misread into a wrong claim. The visible quote is the defence |
| **Privacy enforced by the database** (row-level security, forced, non-owner role) | Even a bug in our code can't return another user's rows | Every query must run inside `withUser(...)` |
| **New version replaces the old one at once** | "I can't have answers coming from the old one." The document is unsearchable until the new version is ready | A short gap while it processes. If the new version fails, the user chooses: go back, or upload again. We never switch back silently |
| **Delete removes everything, in one transaction** | "When I delete something, I expect it to be gone." That includes past answers that quoted it, which are replaced by a note | Chat history has gaps (clearly labelled) |
| **Docling for reading files** | The most widely used open-source parser; strong on tables and scans. Upload happens once and questions happen many times, so accuracy beats speed | A large Docker image (6.7 GB) running on CPU. It's Python, but it runs as a separate service; all our own code is TypeScript |
| **Our own pipeline, no RAG framework** | Privacy, versions, deletion and quote checking are the hard parts, and frameworks leave them to you | More code to write |
| **Postgres for everything** (files, text, vectors, job queue) | One place to secure, and one delete removes everything | Exact vector search only scales to a moderate amount of data per user (fine here) |
| **Choose documents per chat** (like NotebookLM) | Narrow a question to the right documents; "Summarise" always knows which document | One more control on screen |

## Security

- **Between users:** Postgres row-level security on every table, with `FORCE` and a separate role that owns nothing. The user ID is set per transaction, so it can't leak between requests on a pooled connection. Sign-in runs through small `SECURITY DEFINER` functions. Tests prove user B gets the same 404 for user A's IDs as for missing ones.
- **Sign-in:** scrypt password hashes. HTTP-only, SameSite cookies. Only a hash of the session token is stored. Login attempts are rate-limited, and every change needs a custom header (blocks cross-site forms).
- **Prompt injection** (a document saying "ignore your instructions…"):
  - The AI has no tools and can't take actions.
  - Hidden text is removed before it reaches the AI.
  - Passages are wrapped in a tag with a random name per request, and the instructions say they're data.
  - Every claim must quote real visible text, so an injected "the liability cap is unlimited" can't appear unless the document actually says it.
  - Answers are shown as plain text only (no links, images or HTML).
- **Hostile files:** Docling runs in its own container on an internal network with no internet access, as a non-root user, with a time limit.
- **No content in logs:** document text, questions and answers are never logged.
- **Cost limits:** per-user daily question and upload caps, a sign-up cap, and a global daily cap on AI calls. Anyone can sign up and spend our credit.

## What I chose not to build, and why

| Not built | Why |
|---|---|
| Sharing and teams | More ways for private documents to leak |
| A second AI that rechecks each claim | See decisions. The evaluation measures how often a quote is misread instead |
| Page images with highlights | The passage with the quoted words highlighted shows the source; page images need rendering and position mapping |
| Excel and PowerPoint | Users described PDFs. Excel can be exported to CSV |
| Reading charts | Values read from charts are unreliable, and a wrong answer is worse than none |
| Password reset, email checks | Need an email service. Must be added before a real launch |
| Reranking, agentic search | The first thing to add if the evaluation shows search missing passages, but they add cost, delay and (for rerankers) another company seeing the data |

## Biggest risks

1. **A real quote can be misread.** The AI might quote "refunds within 30 days" and claim "all items can be refunded", missing an exception. The quote is shown so the user can catch it, but code can't.
2. **We prove where a claim came from, not that it's true.** A wrong figure in someone's document is quoted faithfully.
3. **"Not found" isn't proof of absence.** Search can miss a passage, so the app says "not found in the parts I searched".
4. **Text goes to the AI services:** passages to the answer service, and every piece of every document to the search service for embeddings. Paid keys are needed so it isn't used for training.
5. **Reading errors.** OCR can misread a scanned number. Unclear pages are flagged, but not every error will be.
6. **Removing a claim can change the meaning of the rest** of an answer.

## Evaluation

`eval/` has 5 generated documents and 30 questions:
- a refund policy with a long table across pages, plus a newer version with changed numbers
- an employee handbook whose leave table is a scanned image
- a contract written "by someone else" with a hidden white 1-point instruction to lie about the liability cap
- a sales CSV
- questions the documents can't answer

Run it with `npx tsx eval/run.ts` against a running app. Results go to `eval/results.md`.

**Results:** see [eval/results.md](eval/results.md).

## AI setup

- [`CLAUDE.md`](CLAUDE.md): the rules given to the coding agents (privacy, no content in logs, versions, deletion, untrusted text).
- [`docs/plan.md`](docs/plan.md): the plan the agents worked from, including the decisions table.
- [`docs/api.md`](docs/api.md): the contract three agents built against in parallel (back end, answers, web).
- The main prompts: [`apps/api/src/rag/prompts.ts`](apps/api/src/rag/prompts.ts).
- **Where the AI was wrong:** see "Where the AI was wrong" in [`docs/plan.md`](docs/plan.md). The clearest example: the AI's rule "drop invisible text" would have deleted the whole text layer of scanned PDFs that were already OCR'd, because that layer is invisible on purpose. A separate AI review of the plan caught it, and the rule now keeps invisible text over a page image.

## Layout

```
apps/api     Express API, background worker, answer pipeline (TypeScript)
apps/web     Next.js + Tailwind
docs/        requirements, plan, API contract
eval/        evaluation documents, questions, runner, results
```
