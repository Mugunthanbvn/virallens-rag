import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Tests share one test database, so run files one at a time.
    fileParallelism: false,
    env: {
      DATABASE_URL: 'postgres://app_user:app_user@localhost:5432/virallens_test',
      MIGRATION_DATABASE_URL: 'postgres://postgres:postgres@localhost:5432/virallens_test',
      AI_PROVIDER: 'fake',
      RUN_WORKER: 'false',
    },
    testTimeout: 30000,
  },
});
