import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildVectorIndex, cacheKey, maxSimilarity } from './vectors.ts';
import type { Embedder } from './types.ts';

const counting = (id: string): Embedder & { n: number } => {
  const e = { n: 0, id, async embed(t: string[]) { e.n += t.length; return t.map((x) => Float32Array.from([x.length, 1].map((v) => v / Math.hypot(x.length, 1)))); } };
  return e;
};

describe('vector cache', () => {
  it('writes once, then loads from disk without embedding', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'emb-'));
    try {
      const items = [{ owner: 'M01.A01' as const, text: 'hello' }, { owner: 'M01.A02' as const, text: 'hello world' }];
      const e1 = counting('m1');
      const a = await buildVectorIndex(items, e1, dir);
      expect(a.cached).toBe(false);
      expect(readdirSync(dir).sort().map((f) => f.split('.')[1])).toEqual(['bin', 'json']);
      const e2 = counting('m1');
      const b = await buildVectorIndex(items, e2, dir);
      expect(b.cached).toBe(true);
      expect(e2.n).toBe(0);
      expect([...b.index.data]).toEqual([...a.index.data]);
      expect(maxSimilarity(b.index, a.index.data.slice(0, 2)).get('M01.A01')).toBeCloseTo(1, 5);
      // different model id -> different key
      expect(cacheKey(['x'], 'a')).not.toBe(cacheKey(['x'], 'b'));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
