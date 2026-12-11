import { z } from 'zod';

const count = (fallback: number) => z.coerce.number().int().positive().default(fallback);

const Env = z.object({
  PORT: count(4000),
  DATABASE_URL: z.string().default('postgres://app_user:app_user@localhost:5432/virallens'),
  MIGRATION_DATABASE_URL: z.string().default('postgres://postgres:postgres@localhost:5432/virallens'),
  AI_PROVIDER: z.enum(['live', 'fake']).optional(),
  AI_BASE_URL: z.string().default(''),
  AI_API_KEY: z.string().default(''),
  AI_MODEL: z.string().default(''),
  // No fallback to the answer URL/key: sending text to a second service must be a choice.
  AI_EMBEDDING_BASE_URL: z.string().default(''),
  AI_EMBEDDING_API_KEY: z.string().default(''),
  AI_EMBEDDING_MODEL: z.string().default(''),
  AI_REASONING_EFFORT: z.string().optional(),
  DOCLING_URL: z.string().default('http://localhost:5001'),
  RUN_WORKER: z.string().optional(),
  COOKIE_SECURE: z.string().optional(),
  MAX_PAGES: count(300),
  QUESTIONS_PER_DAY: count(100),
  UPLOADS_PER_DAY: count(30),
  GLOBAL_AI_CALLS_PER_DAY: count(20000),
  SIGNUPS_PER_DAY: count(500),
  SIGNUPS_PER_IP_PER_15_MIN: count(10),
});

/** Stops the process with a message that names the variable but never shows its value. */
function fail(message: string): never {
  console.error(`config error: ${message}`);
  process.exit(1);
}

// An empty value (e.g. `MAX_PAGES=` in .env) means "not set".
const raw = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== ''));
const parsed = Env.safeParse(raw);
if (!parsed.success) {
  const names = [...new Set(parsed.error.issues.map((i) => String(i.path[0])))];
  fail(`invalid value for ${names.join(', ')}`);
}
const env = parsed.data;

const aiProvider = env.AI_PROVIDER ?? (env.AI_API_KEY ? 'live' : 'fake');
if (aiProvider === 'live') {
  for (const name of ['AI_BASE_URL', 'AI_MODEL', 'AI_EMBEDDING_BASE_URL', 'AI_EMBEDDING_MODEL'] as const) {
    if (!env[name]) fail(`${name} must be set when the live AI provider is used`);
  }
}

export const config = {
  port: env.PORT,
  databaseUrl: env.DATABASE_URL,
  migrationDatabaseUrl: env.MIGRATION_DATABASE_URL,
  aiProvider: aiProvider as 'live' | 'fake',
  ai: {
    baseUrl: env.AI_BASE_URL,
    apiKey: env.AI_API_KEY,
    model: env.AI_MODEL,
    // Optional: sent as reasoning_effort. 'none' turns off thinking (much faster on local models).
    reasoningEffort: env.AI_REASONING_EFFORT,
    embeddingBaseUrl: env.AI_EMBEDDING_BASE_URL,
    embeddingApiKey: env.AI_EMBEDDING_API_KEY,
    embeddingModel: env.AI_EMBEDDING_MODEL,
  },
  doclingUrl: env.DOCLING_URL,
  runWorker: env.RUN_WORKER !== 'false',
  cookieSecure: env.COOKIE_SECURE === 'true',
  limits: {
    maxFileBytes: 25 * 1024 * 1024,
    maxPages: env.MAX_PAGES,
    questionsPerDay: env.QUESTIONS_PER_DAY,
    uploadsPerDay: env.UPLOADS_PER_DAY,
    maxQuestionChars: 2000,
    globalAiCallsPerDay: env.GLOBAL_AI_CALLS_PER_DAY,
    signupsPerDay: env.SIGNUPS_PER_DAY,
    signupsPerIpPer15Min: env.SIGNUPS_PER_IP_PER_15_MIN,
    loginAttemptsPer15Min: 10,
  },
};
