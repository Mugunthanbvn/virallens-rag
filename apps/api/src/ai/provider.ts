// The only place the rest of the app learns about the AI. Swap providers here.
import type { z } from 'zod';

export interface EmbedPassage {
  title: string; // document name (+ heading)
  text: string;
}

export interface GenerateJsonArgs<S extends z.ZodType = z.ZodType> {
  system: string;
  /** User-turn text. Untrusted passages must already be wrapped as data by the caller. */
  prompt: string;
  /** The reply must match this schema; providers validate it before returning. */
  schema: S;
  /** A short name for logs and the fake provider, e.g. 'plan' or 'answer'. Never log content. */
  purpose: string;
}

export interface AIProvider {
  /** One vector per passage, same order, length 768, normalised. */
  embedPassages(passages: EmbedPassage[]): Promise<number[][]>;
  /** One vector per search query, same order, length 768, normalised. One AI call. */
  embedQueries(queries: string[]): Promise<number[][]>;
  /** Returns the reply parsed and validated by `args.schema`. Throws if it doesn't match. */
  generateJson<S extends z.ZodType>(args: GenerateJsonArgs<S>): Promise<z.infer<S>>;
}

export const EMBEDDING_DIMENSIONS = 768;

export function normalise(v: number[]): number[] {
  const len = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / len);
}
