import express from 'express';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../src/ai/fake.js';
import { setProvider } from '../src/ai/index.js';
import { pool } from '../src/db/pool.js';
import { errorHandler, requireCsrfHeader } from '../src/lib/http.js';
import { chatsRouter } from '../src/routes/chats.js';
import { ownerQuery, resetDb } from './helpers.js';
import { idOf, makeDocument, makeUser, replaceVersion } from './ragFixtures.js';

// The chats router behind a stand-in for the session middleware (auth is owned and tested
// elsewhere): the test names the signed-in user with a header.
function testApp() {
  const app = express();
  app.use(express.json());
  app.use(requireCsrfHeader);
  app.use((req, _res, next) => {
    req.userId = req.get('x-test-user') || undefined;
    next();
  });
  app.use('/api', chatsRouter);
  app.use(errorHandler);
  return app;
}

const fake = new FakeProvider();
setProvider(fake);

function as(userId: string) {
  const app = testApp();
  const h = { 'x-test-user': userId, 'X-Requested-With': 'fetch' };
  return {
    get: (url: string) => request(app).get(url).set(h),
    post: (url: string, body?: object) => request(app).post(url).set(h).send(body),
    patch: (url: string, body: object) => request(app).patch(url).set(h).send(body),
    del: (url: string) => request(app).delete(url).set(h),
    stream: (url: string, body: object) =>
      request(app)
        .post(url)
        .set(h)
        .send(body)
        .buffer(true)
        .parse((res, cb) => {
          let data = '';
          res.on('data', (c: Buffer) => (data += c.toString()));
          res.on('end', () => cb(null, data));
        }),
  };
}

function lines(body: unknown): any[] {
  return String(body)
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

let alice: string;
let bob: string;

beforeEach(async () => {
  await resetDb();
  alice = await makeUser('alice@example.com');
  bob = await makeUser('bob@example.com');
});

afterAll(async () => {
  await pool.end();
});

describe('chats CRUD', () => {
  it('creates, lists, renames, scopes and deletes chats', async () => {
    const doc = await makeDocument(alice, 'Policy', [{ body: 'Refunds are issued within 30 days.' }]);
    const a = as(alice);

    const created = await a.post('/api/chats', {});
    expect(created.status).toBe(201);
    expect(created.body.chat).toMatchObject({ title: 'New chat', documentIds: null });
    const id = created.body.chat.id;

    const scoped = await a.post('/api/chats', { documentIds: [doc.documentId] });
    expect(scoped.body.chat.documentIds).toEqual([doc.documentId]);

    const list = await a.get('/api/chats');
    expect(list.body.chats.map((c: { id: string }) => c.id)).toEqual([scoped.body.chat.id, id]);

    const patched = await a.patch(`/api/chats/${id}`, { title: 'Refunds', documentIds: [doc.documentId] });
    expect(patched.body.chat).toMatchObject({ title: 'Refunds', documentIds: [doc.documentId] });
    const unscoped = await a.patch(`/api/chats/${id}`, { documentIds: null });
    expect(unscoped.body.chat).toMatchObject({ title: 'Refunds', documentIds: null });

    const got = await a.get(`/api/chats/${id}`);
    expect(got.body).toMatchObject({ chat: { id, title: 'Refunds' }, messages: [] });

    expect((await a.del(`/api/chats/${id}`)).status).toBe(204);
    expect((await a.get(`/api/chats/${id}`)).status).toBe(404);
  });

  it('validates input', async () => {
    const a = as(alice);
    expect((await a.post('/api/chats', { documentIds: ['not-a-uuid'] })).status).toBe(400);
    expect((await a.get('/api/chats/not-a-uuid')).status).toBe(404);
    const { body } = await a.post('/api/chats', {});
    expect((await a.patch(`/api/chats/${body.chat.id}`, { title: '  ' })).status).toBe(400);
  });

  it("hides other users' chats", async () => {
    const { body } = await as(alice).post('/api/chats', {});
    const id = body.chat.id;
    const b = as(bob);
    expect((await b.get('/api/chats')).body.chats).toEqual([]);
    expect((await b.get(`/api/chats/${id}`)).status).toBe(404);
    expect((await b.patch(`/api/chats/${id}`, { title: 'mine' })).status).toBe(404);
    expect((await b.del(`/api/chats/${id}`)).status).toBe(404);
    expect((await b.stream(`/api/chats/${id}/messages`, { text: 'hi' })).status).toBe(404);
  });

  it('needs a session and the CSRF header', async () => {
    const app = testApp();
    expect((await request(app).get('/api/chats')).status).toBe(401);
    expect((await request(app).post('/api/chats').set('x-test-user', alice).send({})).status).toBe(403);
  });
});

describe('POST /api/chats/:id/messages', () => {
  it('streams user_message, stages and done, and sets the title', async () => {
    await makeDocument(alice, 'Policy', [{ body: 'Refunds are issued within 30 days of a written request.', page: 2 }]);
    const a = as(alice);
    const { body } = await a.post('/api/chats', {});
    const id = body.chat.id;
    fake.responder = ({ prompt }) => ({
      claims: [{ text: 'Refunds take 30 days.', passage_id: idOf(prompt, 'Refunds'), quote: 'Refunds are issued within 30 days' }],
      missing: null,
    });

    const res = await a.stream(`/api/chats/${id}/messages`, { text: 'How long do refunds take?' });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^application\/x-ndjson/);
    const out = lines(res.body);
    expect(out[0]).toMatchObject({ type: 'user_message', message: { role: 'user', content: { text: 'How long do refunds take?' } } });
    expect(out.slice(1, -1)).toEqual(
      ['searching', 'answering', 'checking', 'saving'].map((stage) => ({ type: 'stage', stage })),
    );
    const done = out[out.length - 1];
    expect(done.type).toBe('done');
    expect(done.message.role).toBe('assistant');
    expect(done.message.content).toMatchObject({
      status: 'answered',
      droppedCount: 0,
      missing: null,
      closest: [],
      notSearched: [],
      partialRead: false,
      basedOnOlderVersion: false,
      errorMessage: null,
    });
    expect(Object.keys(done.message.content.claims[0]).sort()).toEqual(
      ['chunkId', 'documentId', 'documentName', 'pageEnd', 'pageStart', 'quote', 'text', 'versionNo'].sort(),
    );

    const chat = await a.get(`/api/chats/${id}`);
    expect(chat.body.chat.title).toBe('How long do refunds take?');
    expect(chat.body.messages.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant']);
  });

  it('marks answers based on an older version when read later', async () => {
    const doc = await makeDocument(alice, 'Policy', [{ body: 'Refunds are issued within 30 days of a written request.' }]);
    const a = as(alice);
    const { body } = await a.post('/api/chats', {});
    fake.responder = ({ prompt }) => ({
      claims: [{ text: 'Refunds take 30 days.', passage_id: idOf(prompt, 'Refunds'), quote: 'Refunds are issued within 30 days' }],
      missing: null,
    });
    await a.stream(`/api/chats/${body.chat.id}/messages`, { text: 'refunds?' });
    let msgs = (await a.get(`/api/chats/${body.chat.id}`)).body.messages;
    expect(msgs[1].content.basedOnOlderVersion).toBe(false);

    await replaceVersion(alice, doc.documentId, 'Policy', [{ body: 'Refunds are issued within 14 days.' }]);
    msgs = (await a.get(`/api/chats/${body.chat.id}`)).body.messages;
    expect(msgs[1].content.basedOnOlderVersion).toBe(true);
  });

  it('sends an error line when a source changes mid-answer', async () => {
    const doc = await makeDocument(alice, 'Policy', [{ body: 'Refunds are issued within 30 days of a written request.' }]);
    const a = as(alice);
    const { body } = await a.post('/api/chats', {});
    fake.responder = async () => {
      await replaceVersion(alice, doc.documentId, 'Policy', [{ body: 'No refunds.' }]);
      return { claims: [], missing: null };
    };
    const out = lines((await a.stream(`/api/chats/${body.chat.id}/messages`, { text: 'refunds?' })).body);
    expect(out[0].type).toBe('user_message');
    expect(out[out.length - 1]).toEqual({
      type: 'error',
      error: { code: 'sources_changed', message: 'A document changed while I was answering. Please ask again.' },
    });
  });

  it('summarises one document', async () => {
    const doc = await makeDocument(alice, 'Policy', [{ body: 'Refunds are issued within 30 days of a written request.' }]);
    const a = as(alice);
    const { body } = await a.post('/api/chats', {});
    fake.responder = () => ({ claims: [], missing: null });
    const res = await a.stream(`/api/chats/${body.chat.id}/messages`, { text: '', mode: 'summarise', documentId: doc.documentId });
    const out = lines(res.body);
    expect(out[0].message.content.text).toBe('Summarise Policy');
    expect(out[out.length - 1].type).toBe('done');
  });

  it('rejects bad requests before streaming', async () => {
    const a = as(alice);
    const { body } = await a.post('/api/chats', {});
    const url = `/api/chats/${body.chat.id}/messages`;
    expect((await a.post(url, { text: 'x'.repeat(2001) })).body.error.code).toBe('too_long');
    expect((await a.post(url, { text: '   ' })).status).toBe(400);
    expect((await a.post(url, { text: 'hi', mode: 'other' })).status).toBe(400);
    expect((await a.post(url, { text: 'hi', mode: 'summarise' })).status).toBe(400);
    expect(await ownerQuery('SELECT 1 FROM messages')).toHaveLength(0);
  });
});
