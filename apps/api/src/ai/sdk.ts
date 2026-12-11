import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { embedMany, generateText, Output, type EmbeddingModel, type LanguageModel } from 'ai';
import type { z } from 'zod';
import { config } from '../config.js';
import { EMBEDDING_DIMENSIONS, normalise, type AIProvider, type EmbedPassage, type GenerateJsonArgs } from './provider.js';

// All AI calls go through the Vercel AI SDK to any OpenAI-compatible service. Switching AI
// is a setting: a URL, a key and a model name (see .env.example). Answers and search can use
// different services, since not every service has embeddings (Anthropic has none).

const TIMEOUT_MS = 180_000; // local models on a laptop can be slow

// Never log prompts, passages or replies. SDK errors carry the request body, which holds
// document text, so they are replaced with an error that names only the error type.
function cleanError(err: unknown): Error {
  return new Error(`AI call failed: ${err instanceof Error ? err.name : 'unknown'}`);
}

function answerModel(): LanguageModel {
  return createOpenAICompatible({
    name: 'answers',
    baseURL: config.ai.baseUrl,
    apiKey: config.ai.apiKey,
    supportsStructuredOutputs: true,
  })(config.ai.model);
}

function embeddingModel(): EmbeddingModel {
  return createOpenAICompatible({
    name: 'search',
    baseURL: config.ai.embeddingBaseUrl,
    apiKey: config.ai.embeddingApiKey,
  }).embeddingModel(config.ai.embeddingModel);
}

export class AiSdkProvider implements AIProvider {
  private answers: LanguageModel;
  private embeddings: EmbeddingModel;

  /** Models default to the configured services; tests pass mock models. */
  constructor(models: { answers?: LanguageModel; embeddings?: EmbeddingModel } = {}) {
    this.answers = models.answers ?? answerModel();
    this.embeddings = models.embeddings ?? embeddingModel();
  }

  async embedPassages(passages: EmbedPassage[]): Promise<number[][]> {
    return this.embed(passages.map((p) => `title: ${p.title} | text: ${p.text}`));
  }

  async embedQueries(queries: string[]): Promise<number[][]> {
    return this.embed(queries.map((q) => `task: question answering | query: ${q}`));
  }

  // embedMany splits the values into as many requests as the model's maxEmbeddingsPerCall needs.
  private async embed(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    let embeddings: number[][];
    try {
      ({ embeddings } = await embedMany({
        model: this.embeddings,
        values: texts,
        dimensions: EMBEDDING_DIMENSIONS,
        abortSignal: AbortSignal.timeout(TIMEOUT_MS),
      }));
    } catch (err) {
      throw cleanError(err);
    }
    if (embeddings.length !== texts.length || embeddings.some((v) => v.length !== EMBEDDING_DIMENSIONS)) {
      throw new Error(`embedding model must return ${texts.length} vectors of ${EMBEDDING_DIMENSIONS} numbers`);
    }
    // Not every service says whether shortened vectors are normalised, so we do it ourselves.
    return embeddings.map(normalise);
  }

  async generateJson<S extends z.ZodType>(args: GenerateJsonArgs<S>): Promise<z.infer<S>> {
    try {
      // Output.object validates the reply against the zod schema and throws if it doesn't match.
      const { output } = await generateText({
        model: this.answers,
        system: args.system,
        prompt: args.prompt,
        output: Output.object<z.infer<S>>({ schema: args.schema }),
        timeout: TIMEOUT_MS,
        providerOptions: config.ai.reasoningEffort ? { answers: { reasoningEffort: config.ai.reasoningEffort } } : undefined,
      });
      return output;
    } catch (err) {
      throw cleanError(err);
    }
  }
}
