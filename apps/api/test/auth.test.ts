import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../src/config.js';
import { app, ownerQuery, resetDb, signedInAgent } from './helpers.js';

const H = { 'X-Requested-With': 'fetch' };

beforeEach(async () => {
  await resetDb();
});

afterEach(() => {
  config.limits.signupsPerIpPer15Min = 10;
  vi.restoreAllMocks();
});

describe('auth', () => {
  it('signs up, reads me, logs out and logs back in', async () => {
    const agent = request.agent(app());
    const signup = await agent.post('/api/auth/signup').set(H).send({ email: 'Ann@Example.com', password: 'long enough pw' });
    expect(signup.status).toBe(201);
    expect(signup.body.user.email).toBe('ann@example.com');

    const me = await agent.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.user).toEqual(signup.body.user);

    expect((await agent.post('/api/auth/logout').set(H)).status).toBe(204);
    expect((await agent.get('/api/auth/me')).status).toBe(401);

    const login = await agent.post('/api/auth/login').set(H).send({ email: 'ann@example.com', password: 'long enough pw' });
    expect(login.status).toBe(200);
    expect(login.body.user.id).toBe(signup.body.user.id);
    expect((await agent.get('/api/auth/me')).status).toBe(200);
  });

  it('sets an HTTP-only, SameSite=Lax session cookie and stores only a hash of it', async () => {
    const res = await request(app()).post('/api/auth/signup').set(H).send({ email: 'b@example.com', password: 'long enough pw' });
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(/^sid=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Path=\//);
    expect(cookie).toMatch(/Expires=/);
    const token = /^sid=([^;]+)/.exec(cookie)![1];
    const sessions = await ownerQuery('SELECT token_hash FROM sessions');
    expect(sessions).toHaveLength(1);
    expect(sessions[0].token_hash).not.toContain(token);
    expect(sessions[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
    const users = await ownerQuery('SELECT password_hash FROM users');
    expect(users[0].password_hash).toMatch(/^scrypt\$/);
    expect(users[0].password_hash).not.toContain('long enough pw');
  });

  it('rejects a wrong password, an unknown email, a short password and a taken email', async () => {
    await signedInAgent('c@example.com');
    const wrong = await request(app()).post('/api/auth/login').set(H).send({ email: 'c@example.com', password: 'wrong password!' });
    expect(wrong.status).toBe(401);
    expect(wrong.body.error.code).toBe('bad_credentials');
    const unknown = await request(app()).post('/api/auth/login').set(H).send({ email: 'nobody@example.com', password: 'wrong password!' });
    expect(unknown.status).toBe(401);
    expect(unknown.body.error.code).toBe('bad_credentials');
    const short = await request(app()).post('/api/auth/signup').set(H).send({ email: 'd@example.com', password: 'short' });
    expect(short.status).toBe(400);
    const taken = await request(app()).post('/api/auth/signup').set(H).send({ email: 'C@example.com', password: 'long enough pw' });
    expect(taken.status).toBe(409);
    expect(taken.body.error.code).toBe('email_taken');
  });

  it('requires the X-Requested-With header on changes (CSRF)', async () => {
    const res = await request(app()).post('/api/auth/signup').send({ email: 'e@example.com', password: 'long enough pw' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('csrf');
    const { agent } = await signedInAgent('f@example.com');
    expect((await agent.post('/api/auth/logout')).status).toBe(403);
    expect((await agent.delete('/api/account')).status).toBe(403);
  });

  it('rate-limits login attempts per email', async () => {
    await signedInAgent('g@example.com');
    for (let i = 0; i < 10; i++) {
      const r = await request(app()).post('/api/auth/login').set(H).send({ email: 'g@example.com', password: 'wrong password!' });
      expect(r.status).toBe(401);
    }
    const blocked = await request(app()).post('/api/auth/login').set(H).send({ email: 'G@example.com', password: 'correct horse battery' });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('too_many_attempts');
  });

  it('ignores a forged or expired session cookie', async () => {
    const res = await request(app()).get('/api/auth/me').set('Cookie', 'sid=forged-token');
    expect(res.status).toBe(401);
    const { agent, user } = await signedInAgent('h@example.com');
    await ownerQuery("UPDATE sessions SET expires_at = now() - interval '1 minute' WHERE user_id = $1", [user.id]);
    expect((await agent.get('/api/auth/me')).status).toBe(401);
  });

  it('rate-limits sign-ups per address', async () => {
    config.limits.signupsPerIpPer15Min = 2;
    for (const email of ['i1@example.com', 'i2@example.com']) {
      expect((await request(app()).post('/api/auth/signup').set(H).send({ email, password: 'long enough pw' })).status).toBe(201);
    }
    const blocked = await request(app()).post('/api/auth/signup').set(H).send({ email: 'i3@example.com', password: 'long enough pw' });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('too_many_attempts');
    expect(await ownerQuery('SELECT 1 FROM users')).toHaveLength(2);
  });

  it('answers malformed or oversized JSON with a clean error and never logs the body', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const secret = 'my-secret-question-text';
    const bad = await request(app())
      .post('/api/auth/login')
      .set(H)
      .set('Content-Type', 'application/json')
      .send(`{"email": "${secret}`);
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ error: { code: 'invalid_json', message: 'The request body is not valid JSON.' } });
    expect(JSON.stringify(bad.body)).not.toContain(secret);

    const big = await request(app())
      .post('/api/auth/login')
      .set(H)
      .send({ email: 'x@example.com', password: secret.repeat(10_000) });
    expect(big.status).toBe(413);
    expect(big.body.error.code).toBe('too_large');
    expect(JSON.stringify(logged.mock.calls)).not.toContain(secret);
  });
});
