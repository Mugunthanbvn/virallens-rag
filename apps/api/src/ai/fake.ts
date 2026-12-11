import type { z } from 'zod';
import { EMBEDDING_DIMENSIONS, normalise, type AIProvider, type EmbedPassage, type GenerateJsonArgs } from './provider.js';

/**
 * Deterministic provider for tests and for running without a key.
 * Embeddings: hashed bag of words, so texts sharing words are close.
 * generateJson: answers come from `responder`, which tests replace. The reply is checked
 * against the same schema as the real provider, so a wrong shape fails the same way.
 */
export class FakeProvider implements AIProvider {
  responder: (args: GenerateJsonArgs) => unknown = () => {
    throw new Error('FakeProvider: no responder set');
  };

  async embedPassages(passages: EmbedPassage[]): Promise<number[][]> {
    return passages.map((p) => fakeEmbed(`${p.title} ${p.text}`));
  }

  async embedQueries(queries: string[]): Promise<number[][]> {
    return queries.map(fakeEmbed);
  }

  async generateJson<S extends z.ZodType>(args: GenerateJsonArgs<S>): Promise<z.infer<S>> {
    return args.schema.parse(await this.responder(args));
  }
}

export function fakeEmbed(text: string): number[] {
  const v = new Array(EMBEDDING_DIMENSIONS).fill(0);
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    let h = 2166136261;
    for (const ch of word) h = Math.imul(h ^ ch.codePointAt(0)!, 16777619);
    v[Math.abs(h) % EMBEDDING_DIMENSIONS] += 1;
  }
  return normalise(v);
}
