import pg from 'pg';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { migrate } from '../src/db/migrate.js';

const OWNER_URL = 'postgres://postgres:postgres@localhost:5432/virallens_test';

/** Fresh tables for a test file. Uses the owner role, so it bypasses row-level security. */
export async function resetDb(): Promise<void> {
  await migrate(OWNER_URL);
  const c = new pg.Client({ connectionString: OWNER_URL });
  await c.connect();
  await c.query(
    'TRUNCATE users, sessions, documents, document_versions, chunks, chats, messages, message_sources, usage, global_usage, login_attempts CASCADE',
  );
  await c.end();
}

/** Run SQL as the owner (bypasses row-level security). Only for test checks. */
export async function ownerQuery(sql: string, params: unknown[] = []) {
  const c = new pg.Client({ connectionString: OWNER_URL });
  await c.connect();
  try {
    return (await c.query(sql, params)).rows;
  } finally {
    await c.end();
  }
}

export function app() {
  return createApp();
}

/** Signs up a user and returns a supertest agent that keeps the cookie and sends the CSRF header. */
export async function signedInAgent(email: string, password = 'correct horse battery') {
  const agent = request.agent(createApp());
  const res = await agent.post('/api/auth/signup').set('X-Requested-With', 'fetch').send({ email, password });
  if (res.status !== 201) throw new Error(`signup failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { agent, user: res.body.user as { id: string; email: string } };
}
