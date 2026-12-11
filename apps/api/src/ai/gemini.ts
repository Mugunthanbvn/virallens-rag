// OWNER: RAG agent. Stub so the app compiles.
import type { AIProvider, EmbedPassage, GenerateJsonArgs } from './provider.js';
export class GeminiProvider implements AIProvider {
  async embedPassages(_p: EmbedPassage[]): Promise<number[][]> { throw new Error('not implemented'); }
  async embedQuery(_q: string): Promise<number[]> { throw new Error('not implemented'); }
  async generateJson<T>(_a: GenerateJsonArgs): Promise<T> { throw new Error('not implemented'); }
}
