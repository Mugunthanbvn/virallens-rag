import { config } from './config.js';
import { createApp } from './app.js';
import { migrate } from './db/migrate.js';
import { startWorker } from './worker/worker.js';

await migrate();
createApp().listen(config.port, () => {
  console.log(`api listening on ${config.port} (ai provider: ${config.aiProvider})`);
});
if (config.runWorker) startWorker();
