import { describe, expect, it } from 'vitest';
import { createTransformersEmbedder } from '@askai/core';
import { OBVIOUS_QUERIES, pct, realRetriever } from './common.ts';

describe('retrieval over the real catalog (BM25 only)', () => {
  it.each(OBVIOUS_QUERIES)('"$q" lands in top-5', async ({ q, any }) => {
    const r = await realRetriever(null);
    const top5 = (await r.retrieve(q, { k: 20 })).slice(0, 5).map((x) => x.id as string);
    expect(top5.some((id) => any.includes(id)), `got ${top5.join(', ')}`).toBe(true);
  });

  it('is deterministic and respects the module quota', async () => {
    const r = await realRetriever(null);
    const a = await r.retrieve('cancel', { k: 20 });
    expect(await r.retrieve('cancel', { k: 20 })).toEqual(a);
    const counts = new Map<string, number>();
    for (const x of a.filter((y) => y.reason === 'ranked')) counts.set(x.id.split('.')[0]!, (counts.get(x.id.split('.')[0]!) ?? 0) + 1);
    expect(Math.max(...counts.values())).toBeLessThanOrEqual(6);
  });
});

describe.skipIf(process.env.RETRIEVAL_EMBED !== '1')('retrieval with real embeddings (RETRIEVAL_EMBED=1)', () => {
  it.each(OBVIOUS_QUERIES)('"$q" lands in top-5', async ({ q, any }) => {
    const r = await embeddedRetriever();
    const times: number[] = [];
    let top5: string[] = [];
    for (let i = 0; i < 5; i++) {
      const t = performance.now();
      top5 = (await r.retrieve(q, { k: 20 })).slice(0, 5).map((x) => x.id as string);
      times.push(performance.now() - t);
    }
    console.log(`[latency] "${q}" p50=${pct(times, 50).toFixed(1)}ms (bm25=${r.lastTimings.bm25.toFixed(1)} embed=${r.lastTimings.embed.toFixed(1)} fuse=${r.lastTimings.fuse.toFixed(1)}) top5=${top5.join(',')}`);
    expect(top5.some((id) => any.includes(id)), `got ${top5.join(', ')}`).toBe(true);
  }, 600_000);
});

let cached: ReturnType<typeof realRetriever> | undefined;
function embeddedRetriever() {
  cached ??= realRetriever(createTransformersEmbedder());
  return cached;
}
