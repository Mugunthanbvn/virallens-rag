import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { Router, type CookieOptions, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { withAnon, withUser } from '../db/pool.js';
import { HttpError, requireUser } from '../lib/http.js';

export const authRouter = Router();

const COOKIE = 'sid';
const SESSION_DAYS = 30;
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

function scrypt(password: string, salt: Buffer, keylen: number, opts: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scryptCb(password, salt, keylen, { ...opts, maxmem: 64 * 1024 * 1024 }, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

/** "scrypt$N$r$p$salt$hash" (base64). A random salt per password. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), key.toString('base64')].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algo, n, r, p, saltB64, hashB64] = stored.split('$');
  if (algo !== 'scrypt' || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, 'base64');
  const key = await scrypt(password, Buffer.from(saltB64, 'base64'), expected.length, { N: Number(n), r: Number(r), p: Number(p) });
  // Constant-time compare, so response time doesn't reveal how much of the hash matched.
  return key.length === expected.length && timingSafeEqual(key, expected);
}

// Used when the email is unknown, so a login takes the same time either way and
// doesn't reveal which emails have accounts.
let dummyHash: Promise<string> | undefined;

/** Only a hash of the session token is stored, so a database leak can't be replayed as cookies. */
const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');

function cookieOptions(): CookieOptions {
  return {
    httpOnly: true, // not readable from page scripts
    sameSite: 'lax', // not sent on cross-site POSTs
    secure: config.cookieSecure,
    path: '/',
  };
}

async function startSession(res: Response, userId: string): Promise<void> {
  const token = randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + SESSION_DAYS * 24 * 3600 * 1000);
  await withAnon((db) => db.query('SELECT auth_create_session($1, $2, $3)', [userId, tokenHash(token), expires]));
  res.cookie(COOKIE, token, { ...cookieOptions(), expires });
}

/** Sets req.userId and req.userEmail when the session cookie is valid. */
export async function loadSession(req: Request, _res: Response, next: NextFunction) {
  try {
    const token = req.cookies?.[COOKIE];
    if (typeof token === 'string' && token.length > 0 && token.length < 200) {
      const { rows } = await withAnon((db) =>
        db.query<{ user_id: string; email: string }>('SELECT * FROM auth_session_user($1)', [tokenHash(token)]),
      );
      if (rows[0]) {
        req.userId = rows[0].user_id;
        req.userEmail = rows[0].email;
      }
    }
    next();
  } catch (err) {
    next(err);
  }
}

const credentials = z.object({
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  password: z.string().max(200),
});

function parseCredentials(body: unknown) {
  const parsed = credentials.safeParse(body);
  if (!parsed.success) throw new HttpError(400, 'invalid_input', 'Enter a valid email and password.');
  return parsed.data;
}

authRouter.post('/auth/signup', async (req, res) => {
  const { email, password } = parseCredentials(req.body);
  if (password.length < 10) throw new HttpError(400, 'weak_password', 'Use a password of at least 10 characters.');
  // Per-address limit, so one client can't use up the global daily sign-up cap. Same
  // 15-minute window as login, since auth_login_attempt prunes the shared table by window.
  const { rows: limit } = await withAnon((db) =>
    db.query<{ ok: boolean }>("SELECT auth_login_attempt($1, $2, interval '15 minutes') AS ok", [
      `signup-ip:${req.ip ?? 'unknown'}`,
      config.limits.signupsPerIpPer15Min,
    ]),
  );
  if (!limit[0].ok) throw new HttpError(429, 'too_many_attempts', 'Too many sign-ups from this network. Please wait 15 minutes and try again.');
  const hash = await hashPassword(password);
  let userId: string | null;
  try {
    const { rows } = await withAnon((db) =>
      db.query<{ id: string | null }>('SELECT auth_create_user($1, $2, $3) AS id', [email, hash, config.limits.signupsPerDay]),
    );
    userId = rows[0]?.id ?? null;
  } catch (err) {
    if ((err as { message?: string }).message === 'signup_cap') {
      throw new HttpError(503, 'signups_closed', 'Sign-ups are paused for today. Please try again tomorrow.');
    }
    throw err;
  }
  if (!userId) throw new HttpError(409, 'email_taken', 'An account with this email already exists.');
  await startSession(res, userId);
  res.status(201).json({ user: { id: userId, email } });
});

authRouter.post('/auth/login', async (req, res) => {
  const { email, password } = parseCredentials(req.body);
  // Rate limits by account and by address, recorded before checking the password so
  // guessing costs an attempt either way.
  const allowed = await withAnon(async (db) => {
    const byEmail = await db.query<{ ok: boolean }>("SELECT auth_login_attempt($1, $2, interval '15 minutes') AS ok", [
      `email:${email}`,
      config.limits.loginAttemptsPer15Min,
    ]);
    const byIp = await db.query<{ ok: boolean }>("SELECT auth_login_attempt($1, $2, interval '15 minutes') AS ok", [
      `ip:${req.ip ?? 'unknown'}`,
      config.limits.loginAttemptsPer15Min * 5,
    ]);
    return byEmail.rows[0].ok && byIp.rows[0].ok;
  });
  if (!allowed) throw new HttpError(429, 'too_many_attempts', 'Too many sign-in attempts. Please wait 15 minutes and try again.');

  const { rows } = await withAnon((db) =>
    db.query<{ id: string; password_hash: string }>('SELECT * FROM auth_find_user($1)', [email]),
  );
  const user = rows[0];
  dummyHash ??= hashPassword('not-a-real-password');
  const ok = await verifyPassword(password, user?.password_hash ?? (await dummyHash));
  if (!user || !ok) throw new HttpError(401, 'bad_credentials', 'Wrong email or password.');
  await startSession(res, user.id);
  res.json({ user: { id: user.id, email } });
});

authRouter.post('/auth/logout', async (req, res) => {
  const token = req.cookies?.[COOKIE];
  if (typeof token === 'string' && token) {
    await withAnon((db) => db.query('SELECT auth_delete_session($1)', [tokenHash(token)]));
  }
  res.clearCookie(COOKIE, cookieOptions());
  res.status(204).end();
});

authRouter.get('/auth/me', (req, res) => {
  const userId = requireUser(req);
  res.json({ user: { id: userId, email: req.userEmail } });
});

authRouter.delete('/account', async (req, res) => {
  const userId = requireUser(req);
  await withUser(userId, async (db) => {
    // message_sources blocks version deletes (NO ACTION), so remove the links first;
    // everything else cascades from the user row (documents, versions, chunks, chats,
    // messages, sessions, usage).
    await db.query('DELETE FROM message_sources WHERE user_id = $1', [userId]);
    await db.query('DELETE FROM users WHERE id = $1', [userId]);
  });
  res.clearCookie(COOKIE, cookieOptions());
  res.status(204).end();
});
