import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { config } from '../src/config.js';
import { REMOVED_ANSWER } from '../src/lib/documents.js';
import { claimJob, processJob, processNextJob } from '../src/worker/worker.js';
import { app, ownerQuery, resetDb, signedInAgent } from './helpers.js';

const H = { 'X-Requested-With': 'fetch' };
const fixtures = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
type Agent = ReturnType<typeof request.agent>;

function upload(agent: Agent, name: string, content: string | Buffer, path = '/api/documents') {
  return agent.post(path).set(H).attach('file', Buffer.isBuffer(content) ? content : Buffer.from(content), name);
}

async function drainQueue() {
  while (await processNextJob()) {
    /* process every queued job */
  }
}

const POLICY_V1 = '# Refunds\n\nRefunds are paid within 14 days of the request.\n';
const POLICY_V2 = '# Refunds\n\nRefunds are paid within 30 days of the request.\n';

/** Inserts a past answer that used `versionId`, as the chat pipeline would. */
async function insertAnswerUsing(userId: string, versionId: string) {
  const [chat] = await ownerQuery('INSERT INTO chats (user_id) VALUES ($1) RETURNING id', [userId]);
  const content = {
    status: 'answered',
    claims: [{ text: 'Refunds take 14 days.', quote: 'Refunds are paid within 14 days', chunkId: '1', documentId: 'x', documentName: 'policy', versionNo: 1, pageStart: null, pageEnd: null }],
    droppedCount: 0,
    missing: null,
    closest: [],
    notSearched: [],
    partialRead: false,
    basedOnOlderVersion: false,
    errorMessage: null,
  };
  const [msg] = await ownerQuery(
    "INSERT INTO messages (user_id, chat_id, role, content) VALUES ($1, $2, 'assistant', $3) RETURNING id",
    [userId, chat.id, JSON.stringify(content)],
  );
  await ownerQuery('INSERT INTO message_sources (message_id, version_id, user_id) VALUES ($1, $2, $3)', [msg.id, versionId, userId]);
  return { chatId: chat.id as string, messageId: msg.id as string };
}

beforeEach(async () => {
  await resetDb();
});

afterEach(() => {
  config.limits.uploadsPerDay = 30;
  config.limits.maxPages = 300;
});

describe('upload checks', () => {
  it('accepts TXT, MD and CSV and queues version 1', async () => {
    const { agent } = await signedInAgent('a@example.com');
    for (const [name, body] of [['notes.txt', 'Hello there.'], ['readme.md', '# Title\n\nText.'], ['data.csv', 'a,b\n1,2\n']]) {
      const res = await upload(agent, name, body);
      expect(res.status).toBe(201);
      expect(res.body.document.latest.status).toBe('queued');
      expect(res.body.document.latest.versionNo).toBe(1);
      expect(res.body.document.live).toBeNull();
      expect(res.body.document.canRollback).toBe(false);
    }
    const list = await agent.get('/api/documents');
    expect(list.body.documents.map((d: { name: string }) => d.name)).toEqual(['data', 'readme', 'notes']);
  });

  it('keeps non-ASCII file names intact', async () => {
    const { agent } = await signedInAgent('a@example.com');
    const res = await upload(agent, 'Résumé – 東京 €.txt', 'Hello there.');
    expect(res.status).toBe(201);
    expect(res.body.document.name).toBe('Résumé – 東京 €');
    expect(res.body.document.latest.filename).toBe('Résumé – 東京 €.txt');
  });

  it('detects the real type from the contents, not the name', async () => {
    const { agent } = await signedInAgent('a@example.com');
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    expect((await upload(agent, 'image.pdf', png)).status).toBe(415);
    expect((await upload(agent, 'image.txt', png)).status).toBe(415);
    expect((await upload(agent, 'binary.txt', Buffer.from([0x68, 0x00, 0x69]))).status).toBe(415);
    expect((await upload(agent, 'latin1.txt', Buffer.from([0x63, 0x61, 0x66, 0xe9]))).status).toBe(415);
    expect((await upload(agent, 'program.exe', 'MZ text')).status).toBe(415);
    // A real PDF with a .txt name is still a PDF.
    const pdf = await upload(agent, 'renamed.txt', readFileSync(join(fixtures, 'hidden.pdf')));
    expect(pdf.status).toBe(201);
    const [v] = await ownerQuery('SELECT mime_type FROM document_versions WHERE id = $1', [pdf.body.document.latest.id]);
    expect(v.mime_type).toBe('application/pdf');
    const docx = await upload(agent, 'policy.docx', readFileSync(join(fixtures, 'policy.docx')));
    expect(docx.status).toBe(201);
  });

  it('rejects password-protected, broken and over-long PDFs before queueing', async () => {
    const { agent } = await signedInAgent('a@example.com');
    const locked = await upload(agent, 'locked.pdf', readFileSync(join(fixtures, 'encrypted.pdf')));
    expect(locked.status).toBe(422);
    expect(locked.body.error.code).toBe('password_protected');
    const broken = await upload(agent, 'broken.pdf', Buffer.from('%PDF-1.7\nthis is not really a pdf'));
    expect(broken.status).toBe(422);
    config.limits.maxPages = 2;
    const long = await upload(agent, 'report.pdf', readFileSync(join(fixtures, 'report.pdf')));
    expect(long.status).toBe(413);
    expect(long.body.error.code).toBe('too_many_pages');
    expect(await ownerQuery('SELECT 1 FROM document_versions')).toHaveLength(0);
  });

  it('rejects files over 25 MB, missing files and signed-out uploads', async () => {
    const { agent } = await signedInAgent('a@example.com');
    const big = await upload(agent, 'big.txt', Buffer.alloc(config.limits.maxFileBytes + 1, 'a'));
    expect(big.status).toBe(413);
    expect(big.body.error.code).toBe('too_large');
    expect((await agent.post('/api/documents').set(H)).status).toBe(400);
    const anon = await request.agent((await import('./helpers.js')).app()).post('/api/documents').set(H).attach('file', Buffer.from('x'), 'a.txt');
    expect(anon.status).toBe(401);
  });

  it('enforces the daily upload cap', async () => {
    config.limits.uploadsPerDay = 2;
    const { agent } = await signedInAgent('a@example.com');
    expect((await upload(agent, 'a.txt', 'one')).status).toBe(201);
    expect((await upload(agent, 'b.txt', 'two')).status).toBe(201);
    const third = await upload(agent, 'c.txt', 'three');
    expect(third.status).toBe(429);
    expect(third.body.error.code).toBe('daily_limit');
    expect(await ownerQuery('SELECT 1 FROM documents')).toHaveLength(2);
  });

  it('finds similar names for "is this a new version?"', async () => {
    const { agent } = await signedInAgent('a@example.com');
    await upload(agent, 'Travel Policy v2.pdf', readFileSync(join(fixtures, 'hidden.pdf')));
    await upload(agent, 'Budget.csv', 'a,b\n1,2');
    const q = (f: string) => agent.get('/api/documents/similar').query({ filename: f });
    expect((await q('travel_policy_FINAL (1).pdf')).body.matches.map((m: { name: string }) => m.name)).toEqual(['Travel Policy v2']);
    expect((await q('Travel-Policy-2026-01-31.docx')).body.matches).toHaveLength(1);
    expect((await q('Travel Polcy.pdf')).body.matches).toHaveLength(1); // a typo is still close
    expect((await q('Expense rules.pdf')).body.matches).toHaveLength(0);
  });
});

describe('versions', () => {
  it('stops v1 answering as soon as v2 is uploaded, and v2 goes live when ready', async () => {
    const { agent } = await signedInAgent('a@example.com');
    const created = await upload(agent, 'policy.md', POLICY_V1);
    const id = created.body.document.id;
    await drainQueue();
    let doc = (await agent.get('/api/documents')).body.documents[0];
    expect(doc.live.versionNo).toBe(1);
    expect(doc.live.status).toBe('ready');
    const v1 = doc.live.id;

    const v2res = await upload(agent, 'policy.md', POLICY_V2, `/api/documents/${id}/versions`);
    expect(v2res.status).toBe(201);
    expect(v2res.body.document.live).toBeNull(); // v1 no longer used, immediately
    expect(v2res.body.document.latest.versionNo).toBe(2);
    const [row] = await ownerQuery('SELECT live_version_id FROM documents WHERE id = $1', [id]);
    expect(row.live_version_id).toBeNull();

    await drainQueue();
    doc = (await agent.get('/api/documents')).body.documents[0];
    expect(doc.live.versionNo).toBe(2);
    // Old chunks are never live: every chunk of the live version is v2 text.
    const live = await ownerQuery(
      'SELECT c.body FROM chunks c JOIN documents d ON d.live_version_id = c.version_id WHERE d.id = $1',
      [id],
    );
    expect(live.map((c) => c.body).join(' ')).toContain('30 days');
    expect(live.map((c) => c.body).join(' ')).not.toContain('14 days');
    const old = await ownerQuery('SELECT id FROM chunks WHERE version_id = $1', [v1]);
    const chunk = await agent.get(`/api/chunks/${old[0].id}`);
    expect(chunk.body.chunk.isLive).toBe(false);
  });

  it('an older version that finishes after a newer upload becomes replaced, never live', async () => {
    const { agent } = await signedInAgent('a@example.com');
    const created = await upload(agent, 'policy.md', POLICY_V1);
    const id = created.body.document.id;
    const job = await claimJob(); // v1 is now being read...
    expect(job).not.toBeNull();
    await upload(agent, 'policy.md', POLICY_V2, `/api/documents/${id}/versions`); // ...when v2 arrives
    expect(await processJob(job!)).toBe('replaced');
    const [v1] = await ownerQuery('SELECT status FROM document_versions WHERE id = $1', [job!.version_id]);
    expect(v1.status).toBe('replaced');
    expect(await ownerQuery('SELECT 1 FROM chunks WHERE version_id = $1', [job!.version_id])).toHaveLength(0);
    let [doc] = await ownerQuery('SELECT live_version_id FROM documents WHERE id = $1', [id]);
    expect(doc.live_version_id).toBeNull();
    await drainQueue();
    [doc] = await ownerQuery('SELECT d.live_version_id, v.version_no FROM documents d JOIN document_versions v ON v.id = d.live_version_id WHERE d.id = $1', [id]);
    expect(doc.version_no).toBe(2);
  });

  it('a queued older version is skipped when a newer one is uploaded', async () => {
    const { agent } = await signedInAgent('a@example.com');
    const created = await upload(agent, 'policy.md', POLICY_V1);
    await upload(agent, 'policy.md', POLICY_V2, `/api/documents/${created.body.document.id}/versions`);
    await drainQueue();
    const rows = await ownerQuery('SELECT version_no, status FROM document_versions ORDER BY version_no');
    expect(rows).toEqual([{ version_no: 1, status: 'replaced' }, { version_no: 2, status: 'ready' }]);
  });

  it('a failed new version leaves the document unsearchable until rollback', async () => {
    const { agent } = await signedInAgent('a@example.com');
    const created = await upload(agent, 'policy.md', POLICY_V1);
    const id = created.body.document.id;
    await drainQueue();
    // A text file with no readable text fails.
    await upload(agent, 'policy.md', '   \n\n  ', `/api/documents/${id}/versions`);
    await drainQueue();
    let doc = (await agent.get('/api/documents')).body.documents[0];
    expect(doc.live).toBeNull();
    expect(doc.latest.status).toBe('failed');
    expect(doc.latest.error).toBe('No readable text was found in this file.');
    expect(doc.canRollback).toBe(true);

    const rb = await agent.post(`/api/documents/${id}/rollback`).set(H);
    expect(rb.status).toBe(200);
    doc = rb.body.document;
    expect(doc.live.versionNo).toBe(1);
    expect(doc.latest.versionNo).toBe(1);
    expect(doc.canRollback).toBe(false);
    expect(await ownerQuery('SELECT 1 FROM document_versions WHERE document_id = $1', [id])).toHaveLength(1);
    expect((await agent.post(`/api/documents/${id}/rollback`).set(H)).status).toBe(409);
  });
});

describe('worker failures', () => {
  it('keeps a PDF queued for retry when the document reader is down', async () => {
    const saved = config.doclingUrl;
    config.doclingUrl = 'http://127.0.0.1:9'; // nothing listens here
    try {
      const { agent } = await signedInAgent('a@example.com');
      const res = await upload(agent, 'hidden.pdf', readFileSync(join(fixtures, 'hidden.pdf')));
      expect(await processNextJob()).toBe(true);
      const [v] = await ownerQuery(
        "SELECT status, attempts, error, lease_until < now() + interval '2 minutes' AS short_lease FROM document_versions WHERE id = $1",
        [res.body.document.latest.id],
      );
      expect(v).toEqual({ status: 'processing', attempts: 1, error: null, short_lease: true });
    } finally {
      config.doclingUrl = saved;
    }
  });
});

describe('deletion', () => {
  it('removes the document, versions, chunks, links, and blanks answers that used it', async () => {
    const { agent, user } = await signedInAgent('a@example.com');
    const created = await upload(agent, 'policy.md', POLICY_V1);
    const id = created.body.document.id;
    await drainQueue();
    await upload(agent, 'policy.md', POLICY_V2, `/api/documents/${id}/versions`);
    await drainQueue();
    const versions = await ownerQuery('SELECT id FROM document_versions WHERE document_id = $1 ORDER BY version_no', [id]);
    const oldAnswer = await insertAnswerUsing(user.id, versions[0].id);
    const newAnswer = await insertAnswerUsing(user.id, versions[1].id);

    expect((await agent.delete(`/api/documents/${id}`).set(H)).status).toBe(204);

    expect(await ownerQuery('SELECT 1 FROM documents WHERE id = $1', [id])).toHaveLength(0);
    expect(await ownerQuery('SELECT 1 FROM document_versions WHERE document_id = $1', [id])).toHaveLength(0);
    expect(await ownerQuery('SELECT 1 FROM chunks WHERE document_id = $1', [id])).toHaveLength(0);
    expect(await ownerQuery('SELECT 1 FROM message_sources WHERE version_id = ANY($1::uuid[])', [versions.map((v) => v.id)])).toHaveLength(0);
    for (const a of [oldAnswer, newAnswer]) {
      const [m] = await ownerQuery('SELECT content FROM messages WHERE id = $1', [a.messageId]);
      expect(m.content).toEqual(REMOVED_ANSWER);
      expect(JSON.stringify(m.content)).not.toContain('Refunds');
    }
    expect((await agent.get('/api/documents')).body.documents).toEqual([]);
    expect((await agent.delete(`/api/documents/${id}`).set(H)).status).toBe(404);
  });

  it('deleting the account removes every row of the user, including linked answers', async () => {
    const { agent, user } = await signedInAgent('a@example.com');
    const other = await signedInAgent('b@example.com');
    const created = await upload(agent, 'policy.md', POLICY_V1);
    await upload(other.agent, 'other.md', POLICY_V1);
    await drainQueue();
    await insertAnswerUsing(user.id, created.body.document.latest.id);
    await ownerQuery("INSERT INTO usage (user_id, uploads) VALUES ($1, 1) ON CONFLICT DO NOTHING", [user.id]);

    const res = await agent.delete('/api/account').set(H);
    expect(res.status).toBe(204);
    expect(String(res.headers['set-cookie'])).toMatch(/sid=;/);
    for (const table of ['sessions', 'documents', 'document_versions', 'chunks', 'chats', 'messages', 'message_sources', 'usage']) {
      expect(await ownerQuery(`SELECT 1 FROM ${table} WHERE user_id = $1`, [user.id])).toHaveLength(0);
    }
    expect(await ownerQuery('SELECT 1 FROM users WHERE id = $1', [user.id])).toHaveLength(0);
    expect((await agent.get('/api/auth/me')).status).toBe(401);
    // The other user is untouched.
    expect((await other.agent.get('/api/documents')).body.documents).toHaveLength(1);
  });
});

describe('privacy', () => {
  it("user B cannot see or change user A's document, versions or chunks", async () => {
    const a = await signedInAgent('a@example.com');
    const b = await signedInAgent('b@example.com');
    const created = await upload(a.agent, 'secret.md', POLICY_V1);
    const id = created.body.document.id;
    await drainQueue();
    const [chunk] = await ownerQuery('SELECT id FROM chunks WHERE document_id = $1', [id]);
    const missing = '00000000-0000-4000-8000-000000000000';

    expect((await b.agent.get('/api/documents')).body.documents).toEqual([]);
    expect((await b.agent.get('/api/documents/similar').query({ filename: 'secret.md' })).body.matches).toEqual([]);
    for (const target of [id, missing]) {
      const del = await b.agent.delete(`/api/documents/${target}`).set(H);
      const ver = await upload(b.agent, 'secret.md', POLICY_V2, `/api/documents/${target}/versions`);
      const rb = await b.agent.post(`/api/documents/${target}/rollback`).set(H);
      // Another user's ID looks exactly like a missing one.
      expect([del.status, ver.status, rb.status]).toEqual([404, 404, 404]);
      expect(del.body).toEqual({ error: { code: 'not_found', message: 'Document not found.' } });
    }
    const chunkRes = await b.agent.get(`/api/chunks/${chunk.id}`);
    expect(chunkRes.status).toBe(404);
    expect((await b.agent.get('/api/chunks/999999999')).body).toEqual(chunkRes.body);

    // Nothing changed for A.
    const [doc] = (await a.agent.get('/api/documents')).body.documents;
    expect(doc.live.versionNo).toBe(1);
    expect((await a.agent.get(`/api/chunks/${chunk.id}`)).body.chunk.body).toContain('14 days');
  });

  it('the app role sees no rows at all without app.user_id', async () => {
    const a = await signedInAgent('a@example.com');
    await upload(a.agent, 'secret.md', POLICY_V1);
    await drainQueue();
    const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await c.connect();
    try {
      for (const table of ['users', 'sessions', 'documents', 'document_versions', 'chunks', 'usage']) {
        expect((await c.query(`SELECT * FROM ${table}`)).rows).toHaveLength(0);
      }
      await expect(c.query('SELECT * FROM login_attempts')).rejects.toThrow();
    } finally {
      await c.end();
    }
  });
});

describe('view document text', () => {
  // One long paragraph: the splitter cuts it into pieces that overlap by one sentence.
  const LONG = Array.from({ length: 120 }, (_, i) => `Clause ${i + 1} sets out rule number ${i + 1} of the policy.`).join(' ');

  it('returns the live version in reading order, never an older version', async () => {
    const { agent } = await signedInAgent('a@example.com');
    const created = await upload(agent, 'policy.md', POLICY_V1);
    const id = created.body.document.id;
    await drainQueue();
    let res = await agent.get(`/api/documents/${id}/text`);
    expect(res.status).toBe(200);
    expect(res.body.document).toMatchObject({ id, name: 'policy', versionNo: 1 });
    expect(res.body.partial).toBe(false);
    expect(res.body.sections.map((s: { body: string }) => s.body).join('\n')).toContain('14 days');

    await upload(agent, 'policy.md', POLICY_V2, `/api/documents/${id}/versions`);
    res = await agent.get(`/api/documents/${id}/text`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('not_ready');

    await drainQueue();
    res = await agent.get(`/api/documents/${id}/text`);
    expect(res.body.document.versionNo).toBe(2);
    const text = res.body.sections.map((s: { body: string }) => s.body).join('\n');
    expect(text).toContain('30 days');
    expect(text).not.toContain('14 days');
  });

  it("another user's document looks exactly like a missing one", async () => {
    const a = await signedInAgent('a@example.com');
    const b = await signedInAgent('b@example.com');
    const id = (await upload(a.agent, 'secret.md', POLICY_V1)).body.document.id;
    await drainQueue();
    const theirs = await b.agent.get(`/api/documents/${id}/text`);
    const missing = await b.agent.get('/api/documents/00000000-0000-4000-8000-000000000000/text');
    expect(theirs.status).toBe(404);
    expect(theirs.body).toEqual(missing.body);
    expect((await b.agent.get('/api/documents/not-a-uuid/text')).status).toBe(404);
    expect((await request(app()).get(`/api/documents/${id}/text`)).status).toBe(401);
  });

  it('is gone once the document is deleted', async () => {
    const { agent } = await signedInAgent('a@example.com');
    const id = (await upload(agent, 'policy.md', POLICY_V1)).body.document.id;
    await drainQueue();
    expect((await agent.delete(`/api/documents/${id}`).set(H)).status).toBe(204);
    expect((await agent.get(`/api/documents/${id}/text`)).status).toBe(404);
  });

  it('shows each sentence of a long paragraph once, though the stored pieces overlap', async () => {
    const { agent } = await signedInAgent('a@example.com');
    const id = (await upload(agent, 'long.txt', LONG)).body.document.id;
    await drainQueue();
    const stored = await ownerQuery('SELECT body FROM chunks WHERE document_id = $1 ORDER BY ord', [id]);
    expect(stored.length).toBeGreaterThan(1);
    const count = (text: string, s: string) => text.split(s).length - 1;
    const storedText = stored.map((r) => r.body as string).join(' ');
    expect(LONG.split(/(?<=\.) /).some((s) => count(storedText, s) > 1)).toBe(true);

    const res = await agent.get(`/api/documents/${id}/text`);
    const shown = res.body.sections.map((s: { body: string }) => s.body).join(' ');
    expect(shown).toBe(LONG);
  });
});
