import { config } from './config.js';
import { createApp } from './app.js';
import { pool } from './db/pool.js';
import { startWorker, stopWorker } from './worker/worker.js';

// Migrations run as their own step (`npm run migrate`, or the `migrate` compose service),
// so this long-running process never holds the database owner's credentials.
const server = createApp().listen(config.port, () => {
  const ai =
    config.aiProvider === 'live' ? `answers: ${config.ai.model}; search: ${config.ai.embeddingModel}` : 'fake';
  console.log(`api listening on ${config.port} (ai ${ai})`);
});
if (config.runWorker) startWorker();

let stopping = false;
function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(`${signal}: shutting down`);
  stopWorker();
  // Give in-flight requests (e.g. an answer being saved) time to finish, then give up.
  setTimeout(() => process.exit(1), 25_000).unref();
  server.close(() => {
    pool.end().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  });
  server.closeIdleConnections();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
