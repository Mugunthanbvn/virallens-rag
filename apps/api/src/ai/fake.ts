import { EMBEDDING_DIMENSIONS, normalise, type AIProvider, type EmbedPassage, type GenerateJsonArgs } from './provider.js';

/**
 * Deterministic provider for tests and for running without a key.
 * Embeddings: hashed bag of words, so texts sharing words are close.
 * generateJson: answers come from `responder`, which tests replace.
 */
export class FakeProvider implements AIProvider {
  responder: (args: GenerateJsonArgs) => unknown = () => {
    throw new Error('FakeProvider: no responder set');
  };

  async embedPassages(passages: EmbedPassage[]): Promise<number[][]> {
    return passages.map((p) => fakeEmbed(`${p.title} ${p.text}`));
  }

  async embedQuery(query: string): Promise<number[]> {
    return fakeEmbed(query);
  }

  async generateJson<T>(args: GenerateJsonArgs): Promise<T> {
    return (await this.responder(args)) as T;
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
