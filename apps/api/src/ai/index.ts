import { config } from '../config.js';
import { FakeProvider } from './fake.js';
import type { AIProvider } from './provider.js';

let provider: AIProvider | undefined;

export async function getProvider(): Promise<AIProvider> {
  if (provider) return provider;
  if (config.aiProvider === 'gemini') {
    const { GeminiProvider } = await import('./gemini.js');
    provider = new GeminiProvider();
  } else {
    provider = new FakeProvider();
  }
  return provider!;
}

/** Tests use this to inject a FakeProvider with a scripted responder. */
export function setProvider(p: AIProvider): void {
  provider = p;
}
