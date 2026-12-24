/** A small least-recently-used cache in front of query embedding, so identical input is embedded once. */
import type { Embedder } from './types.ts';

/**
 * The key is the whole call, not each text: a quantised model's vector for a text depends on which other texts share
 * its batch, so only an identical call is sure to give bit-identical vectors.
 */
export function cachedEmbed(embedder: Embedder, size: number): Embedder['embed'] {
  const cache = new Map<string, Float32Array[]>(); // insertion order = least recently used first
  return async (texts) => {
    if (size <= 0) return embedder.embed(texts);
    const key = JSON.stringify(texts);
    const hit = cache.get(key);
    const vectors = hit ?? await embedder.embed(texts);
    cache.delete(key);
    cache.set(key, vectors);
    if (cache.size > size) cache.delete(cache.keys().next().value!);
    return vectors;
  };
}
