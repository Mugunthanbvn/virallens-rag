import type { NextFunction, Request, Response } from 'express';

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

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message } });
    return;
  }
  // Never log request bodies, document text, questions or answers: only the error type.
  console.error('unhandled error:', err instanceof Error ? `${err.name}: ${err.message}` : 'unknown');
  res.status(500).json({ error: { code: 'internal', message: 'Something went wrong. Please try again.' } });
}
