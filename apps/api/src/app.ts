import cookieParser from 'cookie-parser';
import express from 'express';
import helmet from 'helmet';
import { errorHandler, requireCsrfHeader } from './lib/http.js';
import { loadSession, authRouter } from './routes/auth.js';
import { documentsRouter } from './routes/documents.js';
import { chatsRouter } from './routes/chats.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());
  app.use(requireCsrfHeader);
  app.use(loadSession); // sets req.userId when the session cookie is valid

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });
  app.use('/api', authRouter);
  app.use('/api', documentsRouter);
  app.use('/api', chatsRouter);

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: { code: 'not_found', message: 'Not found.' } });
  });
  app.use(errorHandler);
  return app;
}
