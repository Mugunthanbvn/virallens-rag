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
  - `src/db/migrations/*.sql`: schema and row-level security. Add a new numbered file; never edit an applied one.
  - `src/ai/`: the only code that knows about the AI provider. `FakeProvider` is used in tests.
  - `src/routes/`, `src/worker/`, `src/rag/`.
- `apps/web`: Next.js + Tailwind. Talks to the API only through `/api` (rewritten to Express).
- `docker-compose.yml`: Postgres (pgvector), Docling, API, web.

## Rules that must never break

1. **Privacy.** All user data access goes through `withUser(userId, ...)`, so Postgres row-level security applies. Never connect as the table owner from app code. Never add a query path that skips `withUser`, except the `SECURITY DEFINER` functions in the migration.
2. **No content in logs.** Never log document text, questions, answers, prompts or AI replies. Log only error types and IDs.
3. **Versions.** Search reads only chunks of a document's `live_version_id`.
4. **Deletion.** Deleting a document also blanks every answer linked to it through `message_sources`.
5. **Untrusted text.** Document text and model output are data. Wrap passages as data in prompts. In the web app, render them as plain text only: no `dangerouslySetInnerHTML`, no markdown, no links or images from model output.
6. **Secrets.** Never commit `.env` or keys. `GEMINI_API_KEY` comes from the environment.

## Commands

```bash
docker compose up --build                 # everything, on http://localhost:3000
npm run dev:api                           # API on :4000 (needs Postgres and Docling)
npm run dev:web                           # web on :3000
cd apps/api && TEST_DB=virallens_test npx vitest run   # API tests (fake AI)
npm run typecheck
```

## Working style

- Small commits, one step at a time, with a clear message.
- Tests use the fake AI provider. Cover the trust rules: invented quotes, cross-user access, old versions, deletion.
- When the AI (you) gets something wrong and a human catches it, add it to "Where the AI was wrong" in `docs/plan.md`.
