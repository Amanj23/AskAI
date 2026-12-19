import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ActionDef, ActionId } from '../types.ts';
import type { Embedder } from './types.ts';

export interface VectorIndex {
  /** Row-major, `count * dim` floats. */
  data: Float32Array;
  dim: number;
  owners: ActionId[];
}

export interface VectorText { owner: ActionId; text: string }

/** One vector for name+description, one per synonym, one per paraphrase. */
export function vectorTexts(actions: ActionDef[], paraphrases: Record<string, string[]>): VectorText[] {
  const out: VectorText[] = [];
  for (const a of actions) {
    out.push({ owner: a.id, text: `${a.name}: ${a.description}` });
    for (const s of a.synonyms) out.push({ owner: a.id, text: s });
    for (const p of paraphrases[a.id] ?? []) out.push({ owner: a.id, text: p });
  }
  return out;
}

export function repoRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) return dir;
    dir = resolve(dir, '..');
  }
  return process.cwd();
}

export function defaultCacheDir(): string {
  return join(repoRoot(), '.cache', 'embeddings');
}

export function cacheKey(texts: string[], modelId: string): string {
  const h = createHash('sha256');
  h.update(modelId);
  for (const t of texts) h.update('\u0000' + t);
  return h.digest('hex');
}

export interface BuildResult { index: VectorIndex; cached: boolean; file?: string }

export async function buildVectorIndex(
  items: VectorText[],
  embedder: Embedder,
  cacheDir: string | null,
): Promise<BuildResult> {
  const texts = items.map((i) => i.text);
  const owners = items.map((i) => i.owner);
  const canCache = cacheDir !== null && embedder.id !== undefined;
  let base: string | undefined;
  if (canCache) {
    base = join(cacheDir, cacheKey(texts, embedder.id!));
    if (existsSync(base + '.bin') && existsSync(base + '.json')) {
      try {
        const meta = JSON.parse(readFileSync(base + '.json', 'utf8')) as { dim: number; count: number; owners: ActionId[] };
        const buf = readFileSync(base + '.bin');
        const data = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
        if (meta.count === texts.length && data.length === meta.count * meta.dim) {
          return { index: { data, dim: meta.dim, owners: meta.owners }, cached: true, file: base + '.bin' };
        }
      } catch { /* corrupt cache: rebuild */ }
    }
  }
  const vecs = await embedder.embed(texts);
  const dim = vecs[0]?.length ?? 0;
  const data = new Float32Array(vecs.length * dim);
  vecs.forEach((v, i) => data.set(v, i * dim));
  if (base && cacheDir) {
    mkdirSync(cacheDir, { recursive: true });
    const tmp = `${base}.${process.pid}.tmp`;
    writeFileSync(tmp, Buffer.from(data.buffer, data.byteOffset, data.byteLength));
    renameSync(tmp, base + '.bin');
    writeFileSync(base + '.json', JSON.stringify({ model: embedder.id, dim, count: vecs.length, owners }));
  }
  return { index: { data, dim, owners }, cached: false, ...(base ? { file: base + '.bin' } : {}) };
}

/** Max cosine (vectors are normalised, so dot product) per action. */
export function maxSimilarity(index: VectorIndex, q: Float32Array): Map<ActionId, number> {
  const { data, dim, owners } = index;
  const best = new Map<ActionId, number>();
  for (let i = 0; i < owners.length; i++) {
    let dot = 0;
    const off = i * dim;
    for (let d = 0; d < dim; d++) dot += data[off + d]! * q[d]!;
    const o = owners[i]!;
    const prev = best.get(o);
    if (prev === undefined || dot > prev) best.set(o, dot);
  }
  return best;
}
