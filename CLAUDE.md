# CLAUDE.md

Guidance for AI coding agents working in this repo.

## Read first

- `docs/requirements.md`: the brief.
- `docs/plan.md`: what we build and why. Change the plan first if you disagree with it.
- `docs/api.md`: the HTTP contract between `apps/web` and `apps/api`. Keep both sides in step with it.

## Product rule

The app answers only what it can prove. Every claim carries an exact quote from the user's own document, and code checks that quote before the answer is shown. A wrong answer is worse than no answer: when in doubt, drop the claim and say what wasn't found.

## Layout

- `apps/api`: Express (TypeScript), the background worker and the RAG pipeline.
  - `src/db/migrations/*.sql`: schema and row-level security. Add a new numbered file; never edit an applied one. Migrations run as their own step (`migrate` service), so the API never holds the owner login.
  - `src/ai/`: the only code that knows about the AI provider. All calls go through the Vercel AI SDK to an OpenAI-compatible service, set by URL, key and model name (`AI_*` in `.env.example`). Answers and embeddings are set separately. One model, no fallback chain: on failure the user gets one plain error. `FakeProvider` is used in tests.
  - `src/routes/` (requests checked with zod), `src/worker/` (Docling, hidden-text removal, chunking), `src/rag/` (search, prompts, quote check).
- `apps/web`: Next.js + Tailwind. Talks to the API only through `/api` (rewritten to Express). Server data through TanStack Query; menus and popovers through Radix.
- `docker-compose.yml`: Postgres (pgvector), Docling, migrate (one-off), API, web.

## Simplicity

- Use a standard package or built-in where one does the job (zod, helmet, xmldom, mdast, csv-parse, TanStack Query, Radix, sonner). Keep our own code only where no package fits the trust rules: the quote check, the job queue on Postgres, password hashing on `node:crypto`, the PDF hidden-text scan.
- No layers "just in case": no retry policies, provider switches or fallback models beyond what the AI SDK already does.
- Hidden-text removal may only get stricter.

## Rules that must never break

1. **Privacy.** All user data access goes through `withUser(userId, ...)`, so Postgres row-level security applies. Never connect as the table owner from app code. Never add a query path that skips `withUser`, except the `SECURITY DEFINER` functions in the migration.
2. **No content in logs.** Never log document text, questions, answers, prompts or AI replies. Log only error types and IDs.
3. **Versions.** Search reads only chunks of a document's `live_version_id`.
4. **Deletion.** Deleting a document also blanks every answer linked to it through `message_sources`.
5. **Untrusted text.** Document text and model output are data. Wrap passages as data in prompts. In the web app, render them as plain text only: no `dangerouslySetInnerHTML`, no markdown, no links or images from model output.
6. **Secrets.** Never commit `.env` or keys. `AI_API_KEY` and `AI_EMBEDDING_API_KEY` come from the environment.

## Commands

```bash
docker compose up --build                 # everything, on http://localhost:3000
npm run dev:api                           # API on :4000 (needs Postgres and Docling)
npm run dev:web                           # web on :3000
cd apps/api && TEST_DB=virallens_test npx vitest run   # API tests (fake AI; needs Postgres with pgvector)
npm run typecheck
npm run lint -w apps/web                  # also blocks dangerouslySetInnerHTML / innerHTML
```

## Working style

- Small commits, one step at a time, with a clear message.
- Tests use the fake AI provider. Cover the trust rules: invented quotes, cross-user access, old versions, deletion.
- Changing the embedding model means every stored vector must be rebuilt: re-process the documents.
- When the AI (you) gets something wrong and a human catches it, add it to "Where the AI was wrong" in `docs/plan.md`.
