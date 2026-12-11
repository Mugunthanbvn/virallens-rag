import type { NextFunction, Request, Response } from 'express';
import type { z } from 'zod';

/** Throw this from any route; the error handler turns it into { error: { code, message } }. */
export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      userId?: string;
      userEmail?: string;
    }
  }
}

/** Blocks cross-site form posts: every change must carry a header a plain form can't set. */
export function requireCsrfHeader(req: Request, _res: Response, next: NextFunction): void {
  if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method) && req.get('x-requested-with') !== 'fetch') {
    return next(new HttpError(403, 'csrf', 'Missing request header.'));
  }
  next();
}

export function requireUser(req: Request): string {
  if (!req.userId) throw new HttpError(401, 'unauthenticated', 'Please sign in.');
  return req.userId;
}

/**
 * Validates `data` against `schema`. A mismatch is 400 bad_request with the first issue's
 * message, so give schemas user-facing messages (`{ error: '...' }`).
 */
export function parse<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
  const result = schema.safeParse(data);
  if (!result.success) throw new HttpError(400, 'bad_request', result.error.issues[0]?.message ?? 'The request is not valid.');
  return result.data;
}

type ErrorLike = { name?: string; code?: unknown; status?: unknown; type?: unknown };

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message } });
    return;
  }
  const e = (typeof err === 'object' && err !== null ? err : {}) as ErrorLike;
  // body-parser errors. Their message can quote the request body, so it is never used.
  if (e.type === 'entity.parse.failed') {
    res.status(400).json({ error: { code: 'invalid_json', message: 'The request body is not valid JSON.' } });
    return;
  }
  if (e.type === 'entity.too.large') {
    res.status(413).json({ error: { code: 'too_large', message: 'The request body is too large.' } });
    return;
  }
  if (typeof e.status === 'number' && e.status >= 400 && e.status < 500) {
    res.status(e.status).json({ error: { code: 'bad_request', message: 'The request is not valid.' } });
    return;
  }
  // Name and database error code only: messages can contain user content.
  const code = typeof e.code === 'string' ? ` (${e.code})` : '';
  console.error(`unhandled error: ${err instanceof Error ? err.name : 'unknown'}${code}`);
  res.status(500).json({ error: { code: 'internal', message: 'Something went wrong. Please try again.' } });
}
