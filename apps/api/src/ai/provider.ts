// The only place the rest of the app learns about the AI. Swap providers here.

export interface EmbedPassage {
  title: string; // document name (+ heading)
  text: string;
}

export interface GenerateJsonArgs {
  system: string;
  /** User-turn text. Untrusted passages must already be wrapped as data by the caller. */
  prompt: string;
  /** JSON schema the reply must follow. */
  schema: Record<string, unknown>;
  /** A short name for logs and the fake provider, e.g. 'plan' or 'answer'. Never log content. */
  purpose: string;
}

export interface AIProvider {
  /** One vector per passage, same order, length 768, normalised. */
  embedPassages(passages: EmbedPassage[]): Promise<number[][]>;
  /** One vector for a search query, length 768, normalised. */
  embedQuery(query: string): Promise<number[]>;
  /** Returns the parsed JSON reply. Throws if the reply is not valid JSON. */
  generateJson<T>(args: GenerateJsonArgs): Promise<T>;
}

export const EMBEDDING_DIMENSIONS = 768;

export function normalise(v: number[]): number[] {
  const len = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / len);
}
