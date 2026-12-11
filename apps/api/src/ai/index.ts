import { config } from '../config.js';
import { FakeProvider } from './fake.js';
import type { AIProvider } from './provider.js';
import { AiSdkProvider } from './sdk.js';

let provider: AIProvider | undefined;

export function getProvider(): AIProvider {
  provider ??= config.aiProvider === 'live' ? new AiSdkProvider() : new FakeProvider();
  return provider;
}

/** Tests use this to inject a FakeProvider with a scripted responder. */
export function setProvider(p: AIProvider): void {
  provider = p;
}
