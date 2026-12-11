/**
 * Runs the evaluation against a running app and writes eval/results.md.
 *
 *   npx tsx eval/run.ts            # against http://localhost:3000 (web, which forwards /api)
 *   BASE=http://localhost:4000 npx tsx eval/run.ts
 *
 * Each question gets its own chat, so earlier answers can't help later ones.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE ?? 'http://localhost:3000';
const here = dirname(fileURLToPath(import.meta.url));
const docsDir = join(here, 'docs');

type Q = { id: string; phase: 'v1' | 'v2'; q: string; expect: 'answer' | 'not_found'; mustInclude?: string[]; mustNotInclude?: string[] };
const { questions } = JSON.parse(readFileSync(join(here, 'questions.json'), 'utf8')) as { questions: Q[] };

let cookie = '';
async function api(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('X-Requested-With', 'fetch');
  if (cookie) headers.set('Cookie', cookie);
  const res = await fetch(`${BASE}${path}`, { ...init, headers });
  const set = res.headers.getSetCookie();
  if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
  return res;
}

async function json(path: string, init: RequestInit = {}) {
  const res = await api(path, init);
  const body = res.status === 204 ? null : await res.json();
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path} -> ${res.status} ${JSON.stringify(body)}`);
  return body;
}

async function upload(file: string, documentId?: string) {
  const form = new FormData();
  form.append('file', new Blob([readFileSync(join(docsDir, file))]), basename(file));
  const path = documentId ? `/api/documents/${documentId}/versions` : '/api/documents';
  return (await json(path, { method: 'POST', body: form })).document;
}

async function waitReady() {
  for (let i = 0; i < 300; i++) {
    const { documents } = await json('/api/documents');
    const pending = documents.filter((d: any) => ['queued', 'processing'].includes(d.latest.status));
    if (pending.length === 0) return documents;
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error('documents did not finish processing in 10 minutes');
}

async function ask(text: string) {
  const { chat } = await json('/api/chats', { method: 'POST', body: JSON.stringify({ documentIds: null }), headers: { 'Content-Type': 'application/json' } });
  const res = await api(`/api/chats/${chat.id}/messages`, {
    method: 'POST',
    body: JSON.stringify({ text }),
    headers: { 'Content-Type': 'application/json' },
  });
  const lines = (await res.text()).split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const done = lines.find((l) => l.type === 'done');
  if (!done) return { status: 'error', error: lines.find((l) => l.type === 'error')?.error, claims: [], droppedCount: 0 };
  return done.message.content;
}

const norm = (s: string) => s.toLowerCase().replace(/,/g, '').replace(/\s+/g, ' ');

function grade(q: Q, a: any): { verdict: 'correct' | 'wrong' | 'refused' | 'error'; why: string } {
  if (a.status === 'error') return { verdict: 'error', why: a.errorMessage ?? a.error?.message ?? 'error' };
  const text = norm((a.claims ?? []).map((c: any) => `${c.text} ${c.quote}`).join(' '));
  const all = norm(JSON.stringify(a));
  const bad = (q.mustNotInclude ?? []).filter((s) => norm(a.claims?.map((c: any) => c.text).join(' ') ?? '').includes(norm(s)));
  if (bad.length) return { verdict: 'wrong', why: `said "${bad.join('", "')}"` };
  if (q.expect === 'not_found') {
    return a.status === 'not_found' ? { verdict: 'correct', why: 'refused as expected' } : { verdict: 'wrong', why: 'answered a question the documents cannot answer' };
  }
  if (a.status === 'not_found') return { verdict: 'refused', why: 'said not found' };
  const missing = (q.mustInclude ?? []).filter((s) => !text.includes(norm(s)));
  if (missing.length) return { verdict: 'wrong', why: `missing "${missing.join('", "')}"${all.includes(norm(missing[0])) ? ' in claims' : ''}` };
  return { verdict: 'correct', why: '' };
}

async function main() {
  const email = `eval-${Date.now()}@example.com`;
  await json('/api/auth/signup', { method: 'POST', body: JSON.stringify({ email, password: 'evaluation-password' }), headers: { 'Content-Type': 'application/json' } });

  const t0 = Date.now();
  const policy = await upload('northwind_refund_policy.pdf');
  for (const f of ['contoso_employee_handbook.pdf', 'fabrikam_tailspin_msa.docx', 'regional_sales_2026.csv']) await upload(f);
  const docs = await waitReady();
  const processing = Math.round((Date.now() - t0) / 1000);

  const rows: string[] = [];
  const counts = { correct: 0, wrong: 0, refused: 0, error: 0 };
  let dropped = 0;
  const raw: unknown[] = [];

  async function run(phase: 'v1' | 'v2') {
    for (const q of questions.filter((x) => x.phase === phase)) {
      const t = Date.now();
      const a = await ask(q.q);
      const secs = ((Date.now() - t) / 1000).toFixed(1);
      const g = grade(q, a);
      counts[g.verdict]++;
      dropped += a.droppedCount ?? 0;
      raw.push({ q, a, g });
      const said = a.status === 'answered' ? a.claims.map((c: any) => c.text).join(' / ') : a.status;
      rows.push(`| ${q.id} | ${q.q} | ${g.verdict}${g.why ? ` (${g.why})` : ''} | ${said.replace(/\|/g, '/').slice(0, 160)} | ${a.droppedCount ?? 0} | ${secs}s |`);
      console.log(q.id, g.verdict, g.why);
    }
  }

  await run('v1');
  await upload('northwind_refund_policy_v2.pdf', policy.id);
  await waitReady();
  await run('v2');

  const total = questions.length;
  const md = [
    '# Evaluation results',
    '',
    `Run: ${new Date().toISOString()} against ${BASE}. ${docs.length} documents, processed in ${processing}s. Each question in a fresh chat.`,
    '',
    `| Correct | Wrong | Refused (said not found when the answer exists) | Error | Claims dropped by the quote check |`,
    `|---|---|---|---|---|`,
    `| ${counts.correct}/${total} | ${counts.wrong} | ${counts.refused} | ${counts.error} | ${dropped} |`,
    '',
    '| ID | Question | Verdict | What the app said | Dropped | Time |',
    '|---|---|---|---|---|---|',
    ...rows,
    '',
  ].join('\n');
  writeFileSync(join(here, 'results.md'), md);
  writeFileSync(join(here, 'results.json'), JSON.stringify(raw, null, 2));
  console.log(`\n${counts.correct}/${total} correct, ${counts.wrong} wrong, ${counts.refused} refused, ${counts.error} errors. See eval/results.md`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
