import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ActionDef, Registry } from '../types.ts';
import { cachedEmbed } from './query-cache.ts';
import { createRetriever } from './retriever.ts';
import type { Embedder } from './types.ts';

/** Like a quantised model: a text's vector depends on the batch it is in. */
function batchSensitive(): Embedder & { calls: string[][] } {
  const calls: string[][] = [];
  return {
    calls,
    async embed(texts) {
      calls.push(texts);
      return texts.map((t) => Float32Array.from([t.length, texts.join('').length, 1]).map((x, _, v) => x / Math.hypot(...v)));
    },
  };
}

const action = (id: ActionDef['id'], name: string): ActionDef => ({
  id, moduleId: id.split('.')[0] as ActionDef['moduleId'], key: name, name, description: name, kind: 'custom', risk: 'read',
  entity: 'x', input: z.object({}), output: z.unknown(), synonyms: [], idempotent: true, handler: () => ({}),
});
const actions = [action('M01.A01', 'find contact'), action('M02.A01', 'void invoice'), action('M03.A01', 'cancel meeting')];
const registry: Registry<unknown> = { modules: () => [], action: (id) => actions.find((a) => a.id === id), actions: () => actions, entityCard: () => undefined };

describe('query embedding cache', () => {
  it('embeds an identical call once and returns the same vectors as uncached', async () => {
    const inner = batchSensitive();
    const embed = cachedEmbed(inner, 8);
    for (const texts of [['a one'], ['a one', 'b three'], ['a one'], ['a one', 'b three']]) {
      expect(await embed(texts)).toEqual(await batchSensitive().embed(texts));
    }
    expect(inner.calls).toEqual([['a one'], ['a one', 'b three']]);
  });

  it('drops the least recently used entry when full', async () => {
    const inner = batchSensitive();
    const embed = cachedEmbed(inner, 2);
    for (const t of ['a', 'b', 'a', 'c', 'a', 'b']) await embed([t]);
    expect(inner.calls.flat()).toEqual(['a', 'b', 'c', 'b']);
  });

  it('does not keep a failed call', async () => {
    let n = 0;
    const embed = cachedEmbed({ embed: async () => { if (n++ === 0) throw new Error('boom'); return [Float32Array.of(1)]; } }, 2);
    await expect(embed(['a'])).rejects.toThrow('boom');
    await expect(embed(['a'])).resolves.toHaveLength(1);
  });

  it('gives the same retrieval results with and without the cache', async () => {
    const make = (queryCacheSize: number, embedder: Embedder) => createRetriever({ registry, embedder, config: { cacheDir: null, queryCacheSize, clauseMinK: 1 } });
    const inner = batchSensitive();
    const cached = await make(512, inner);
    const plain = await make(0, batchSensitive());
    const queries = ['void the invoice and cancel the meeting', 'find a contact', 'void the invoice and cancel the meeting'];
    for (const q of queries) expect(await cached.retrieve(q, { k: 3 })).toEqual(await plain.retrieve(q, { k: 3 }));
    expect(inner.calls).toHaveLength(5); // the action index, the first query, each of its 2 clauses alone (D-59), the second query
  });
});
