import { GoogleGenAI } from '@google/genai';
import { config } from '../config.js';
import { EMBEDDING_DIMENSIONS, normalise, type AIProvider, type EmbedPassage, type GenerateJsonArgs } from './provider.js';

// Gemini through @google/genai 3.9.0.
// - Answers use the Interactions API (`ai.interactions.create`), which the SDK recommends for
//   new code; its types cover everything we need: `store: false`, `system_instruction`,
//   `response_format` with a JSON schema, and `generation_config.thinking_level`.
// - Embeddings use `ai.models.embedContent`: the Interactions API has no embedding call.
// Never log prompts, passages or replies: only error types and status codes.

const EMBED_BATCH = 100; // batchEmbedContents accepts at most 100 requests per call
const TIMEOUT_MS = 60_000;

function httpStatus(err: unknown): number | undefined {
  const s = (err as { status?: unknown } | null)?.status;
  return typeof s === 'number' ? s : undefined;
}

/** One retry on rate limits and server errors; everything else fails at once. */
async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const status = httpStatus(err);
    if (status === undefined || (status !== 429 && status < 500)) throw err;
    await new Promise((r) => setTimeout(r, 1500));
    return fn();
  }
}

export class GeminiProvider implements AIProvider {
  private ai = new GoogleGenAI({ apiKey: config.geminiApiKey });

  async embedPassages(passages: EmbedPassage[]): Promise<number[][]> {
    const out: number[][] = [];
    for (let i = 0; i < passages.length; i += EMBED_BATCH) {
      const batch = passages.slice(i, i + EMBED_BATCH);
      out.push(...(await this.embed(batch.map((p) => `title: ${p.title} | text: ${p.text}`))));
    }
    return out;
  }

  async embedQuery(query: string): Promise<number[]> {
    const [v] = await this.embed([`task: question answering | query: ${query}`]);
    return v;
  }

  private async embed(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const res = await withRetry(() =>
      this.ai.models.embedContent({
        model: config.geminiEmbeddingModel,
        // Each text is its own Content object. A plain list of strings is turned by the SDK
        // into ONE Content with many parts, which gemini-embedding-2 embeds as one vector.
        contents: texts.map((text) => ({ role: 'user', parts: [{ text }] })),
        config: { outputDimensionality: EMBEDDING_DIMENSIONS, httpOptions: { timeout: TIMEOUT_MS } },
      }),
    );
    const vectors = (res.embeddings ?? []).map((e) => e.values ?? []);
    if (vectors.length !== texts.length) {
      throw new Error(`embedding count mismatch: sent ${texts.length}, got ${vectors.length}`);
    }
    for (const v of vectors) {
      if (v.length !== EMBEDDING_DIMENSIONS) throw new Error(`embedding has ${v.length} dimensions`);
    }
    // Google doesn't say whether shortened vectors are normalised, so we do it ourselves.
    return vectors.map(normalise);
  }

  async generateJson<T>(args: GenerateJsonArgs): Promise<T> {
    const result = await withRetry(() =>
      this.ai.interactions.create(
        {
          model: config.geminiModel,
          store: false, // don't keep document text or questions on Google's side
          system_instruction: args.system,
          input: args.prompt,
          response_format: { type: 'text', mime_type: 'application/json', schema: args.schema },
          generation_config: { thinking_level: 'low' },
        },
        // The SDK retries up to 4 times by default; we want exactly one retry (above).
        { retries: { strategy: 'none' }, timeout_ms: TIMEOUT_MS },
      ),
    );
    if (result.status !== 'completed' || !result.output_text) {
      throw new Error(`gemini ${args.purpose}: interaction ${result.status}`);
    }
    try {
      return JSON.parse(result.output_text) as T;
    } catch {
      throw new Error(`gemini ${args.purpose}: reply is not JSON`);
    }
  }
}
