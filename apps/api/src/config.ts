// All settings come from environment variables. Secrets are never committed.
function num(name: string, fallback: number): number {
  const v = process.env[name];
  return v ? Number(v) : fallback;
}

export const config = {
  port: num('PORT', 4000),
  // App connection: the non-owner role, always subject to row-level security.
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://app_user:app_user@localhost:5432/virallens',
  // Owner connection: only used to run migrations.
  migrationDatabaseUrl:
    process.env.MIGRATION_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/virallens',
  geminiApiKey: process.env.GEMINI_API_KEY ?? '',
  // 'gemini' in real use; 'fake' in tests and when no key is set.
  aiProvider: (process.env.AI_PROVIDER ?? (process.env.GEMINI_API_KEY ? 'gemini' : 'fake')) as
    | 'gemini'
    | 'fake',
  geminiModel: process.env.GEMINI_MODEL ?? 'gemini-4-hydrogen',
  geminiEmbeddingModel: process.env.GEMINI_EMBEDDING_MODEL ?? 'gemini-embedding-2',
  doclingUrl: process.env.DOCLING_URL ?? 'http://localhost:5001',
  runWorker: process.env.RUN_WORKER !== 'false',
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  limits: {
    maxFileBytes: 25 * 1024 * 1024,
    maxPages: num('MAX_PAGES', 300),
    questionsPerDay: num('QUESTIONS_PER_DAY', 100),
    uploadsPerDay: num('UPLOADS_PER_DAY', 30),
    maxQuestionChars: 2000,
    globalAiCallsPerDay: num('GLOBAL_AI_CALLS_PER_DAY', 20000),
    signupsPerDay: num('SIGNUPS_PER_DAY', 500),
    loginAttemptsPer15Min: 10,
  },
};
