/** Builds the embedding cache for the real catalog and reports build time + query latency. */
import { createRegistry } from '@askai/catalog';
import { createTransformersEmbedder, createRetriever } from '@askai/core';
import { loadParaphrases, pct } from './common.ts';

import type { Registry } from '@askai/core';
const registry = createRegistry() as unknown as Registry<unknown>;
const paraphrases = loadParaphrases();
const embedder = createTransformersEmbedder();

let t = performance.now();
const retriever = await createRetriever({ registry, paraphrases, embedder });
console.log(`build (model load + vectors, or cache load): ${((performance.now() - t) / 1000).toFixed(2)}s`);

const queries = registry.actions().slice(0, 500).map((a) => a.name).filter((_, i) => i % 10 === 0).slice(0, 50);
await retriever.retrieve('warm up'); // first inference JIT
const total: number[] = [];
const emb: number[] = [];
for (const q of queries) {
  t = performance.now();
  await retriever.retrieve(q);
  total.push(performance.now() - t);
  emb.push(retriever.lastTimings.embed);
}
console.log(`queries: ${queries.length} (action names)`);
console.log(`total latency  p50=${pct(total, 50).toFixed(1)}ms p95=${pct(total, 95).toFixed(1)}ms`);
console.log(`embed latency  p50=${pct(emb, 50).toFixed(1)}ms p95=${pct(emb, 95).toFixed(1)}ms`);
