// The real provider, with the AI SDK's mock models in place of a service. No database needed.
import { MockEmbeddingModelV4, MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { EMBEDDING_DIMENSIONS } from '../src/ai/provider.js';
import { AiSdkProvider } from '../src/ai/sdk.js';
import { ANSWER_SCHEMA } from '../src/rag/prompts.js';

function replying(text: string) {
  return new MockLanguageModelV4({
    doGenerate: {
      content: [{ type: 'text', text }],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: {
        inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 1, text: 1, reasoning: undefined },
      },
      warnings: [],
    },
  });
}

function embedding(values: number[][]) {
  return new MockEmbeddingModelV4({ maxEmbeddingsPerCall: null, doEmbed: async () => ({ embeddings: values, warnings: [] }) });
}

const vector = (head: number[], length = EMBEDDING_DIMENSIONS) => [...head, ...new Array(length - head.length).fill(0)];

const args = { system: 'system', prompt: 'prompt', schema: ANSWER_SCHEMA, purpose: 'answer' };

describe('AiSdkProvider.generateJson', () => {
  it('returns the reply parsed by the zod schema', async () => {
    const reply = { claims: [{ text: 'Refunds take 30 days.', passage_id: 'P1', quote: 'Refunds are issued within 30 days' }], missing: null };
    const answers = replying(JSON.stringify(reply));
    const provider = new AiSdkProvider({ answers, embeddings: embedding([]) });
    expect(await provider.generateJson(args)).toEqual(reply);
    // the schema is sent to the service as a closed JSON schema
    const format = answers.doGenerateCalls[0].responseFormat;
    expect(format).toMatchObject({ type: 'json', schema: { type: 'object', additionalProperties: false } });
  });

  it('rejects a reply that does not match the schema', async () => {
    for (const text of ['{"claims": "yes", "missing": null}', 'not json at all', '{"claims": [{"text": "x"}], "missing": null}']) {
      const provider = new AiSdkProvider({ answers: replying(text), embeddings: embedding([]) });
      await expect(provider.generateJson(args)).rejects.toThrow(/^AI call failed: AI_NoObjectGeneratedError$/);
    }
  });

  it('throws an error that names only the error type', async () => {
    class LeakyError extends Error {
      name = 'LeakyError';
    }
    const answers = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new LeakyError('request body: secret document text');
      },
    });
    const provider = new AiSdkProvider({ answers, embeddings: embedding([]) });
    const err = (await provider.generateJson(args).catch((e) => e)) as Error;
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe('AI call failed: LeakyError');
    expect(err.cause).toBeUndefined();
    expect(JSON.stringify(err, Object.getOwnPropertyNames(err))).not.toContain('secret');
  });
});

describe('AiSdkProvider embeddings', () => {
  it('embeds all queries in one call, labelled, at 768 dimensions, normalised', async () => {
    const embeddings = embedding([vector([3, 4]), vector([0, 0, 2])]);
    const provider = new AiSdkProvider({ answers: replying('{}'), embeddings });
    const out = await provider.embedQueries(['refunds', 'fees']);
    expect(embeddings.doEmbedCalls).toHaveLength(1);
    expect(embeddings.doEmbedCalls[0].values).toEqual([
      'task: question answering | query: refunds',
      'task: question answering | query: fees',
    ]);
    expect(embeddings.doEmbedCalls[0].dimensions).toBe(EMBEDDING_DIMENSIONS);
    expect(out[0].slice(0, 2)).toEqual([0.6, 0.8]);
    expect(out[1][2]).toBe(1);
  });

  it('labels passages with their title', async () => {
    const embeddings = embedding([vector([1])]);
    const provider = new AiSdkProvider({ answers: replying('{}'), embeddings });
    await provider.embedPassages([{ title: 'Policy > Refunds', text: 'Refunds are issued within 30 days.' }]);
    expect(embeddings.doEmbedCalls[0].values).toEqual(['title: Policy > Refunds | text: Refunds are issued within 30 days.']);
  });

  it('rejects vectors of the wrong size or count', async () => {
    const wrongSize = new AiSdkProvider({ answers: replying('{}'), embeddings: embedding([vector([1], 1024)]) });
    await expect(wrongSize.embedQueries(['refunds'])).rejects.toThrow(/768/);
    const wrongCount = new AiSdkProvider({ answers: replying('{}'), embeddings: embedding([vector([1])]) });
    await expect(wrongCount.embedQueries(['refunds', 'fees'])).rejects.toThrow(/^AI call failed: /);
  });

  it("leaves batching to the SDK, by the model's maxEmbeddingsPerCall", async () => {
    const embeddings = new MockEmbeddingModelV4({
      maxEmbeddingsPerCall: 2,
      doEmbed: async ({ values }) => ({ embeddings: values.map(() => vector([1])), warnings: [] }),
    });
    const provider = new AiSdkProvider({ answers: replying('{}'), embeddings });
    const passages = ['a', 'b', 'c'].map((text) => ({ title: 't', text }));
    expect(await provider.embedPassages(passages)).toHaveLength(3);
    expect(embeddings.doEmbedCalls.map((c) => c.values.length)).toEqual([2, 1]);
  });

  it('makes no call for an empty list', async () => {
    const embeddings = embedding([]);
    const provider = new AiSdkProvider({ answers: replying('{}'), embeddings });
    expect(await provider.embedQueries([])).toEqual([]);
    expect(embeddings.doEmbedCalls).toHaveLength(0);
  });

  it('throws an error that names only the error type', async () => {
    const embeddings = new MockEmbeddingModelV4({
      doEmbed: async () => {
        throw new TypeError('secret document text');
      },
    });
    const provider = new AiSdkProvider({ answers: replying('{}'), embeddings });
    await expect(provider.embedPassages([{ title: 't', text: 'secret document text' }])).rejects.toThrow(/^AI call failed: TypeError$/);
  });
});
