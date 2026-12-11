import { defineConfig } from 'vitest/config';

// Each agent or CI job can point at its own database with TEST_DB=name.
const db = process.env.TEST_DB ?? 'virallens_test';

export default defineConfig({
  test: {
    // Tests share one test database, so run files one at a time.
    fileParallelism: false,
    env: {
      DATABASE_URL: `postgres://app_user:app_user@localhost:5432/${db}`,
      MIGRATION_DATABASE_URL: `postgres://postgres:postgres@localhost:5432/${db}`,
      AI_PROVIDER: 'fake',
      RUN_WORKER: 'false',
    },
    testTimeout: 30000,
  },
});
