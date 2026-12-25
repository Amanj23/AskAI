import MiniSearch from 'minisearch';
import type { ActionDef, ActionId } from '../types.ts';
import { buildCards } from './cards.ts';
import { createTransformersEmbedder } from './embedder.ts';
import { cachedEmbed } from './query-cache.ts';
import type { CreateRetrieverOptions, Embedder, Retrieved, RetrieveOptions, Retriever, RetrieverConfig, Timings } from './types.ts';
import { buildVectorIndex, defaultCacheDir, maxSimilarity, vectorTexts, type VectorIndex } from './vectors.ts';

export const DEFAULT_CONFIG: RetrieverConfig = {
  boosts: { name: 3, synonyms: 2, paraphrases: 1.5, description: 1, module: 1, useWhen: 0.5, inputs: 0.5 },
  fuzzy: 0.2,
  prefix: true,
  rrfK: 60,
  fusionDepth: 100,
  moduleBoost: 1.5,
  entityBoost: 1.3,
  defaultK: 20,
  clauseHits: 2,
  /** Smallest k that reserves slots per clause: above triage's short list (8), below the planner's smallest (15). */
  clauseMinK: 12,
  maxPerModule: 6,
  overlapPerAction: 2,
  overlapIgnore: ['search', 'get', 'create'],
  overlapCapFraction: 0.5,
  plannerOverlapCapFraction: 0.75,
  needsCap: 6,
  writeNeedsUncapped: true,
  /** Second-level needs (needs of needs). */
  needsCap2: 3,
  cacheDir: null, // resolved below
  queryCacheSize: 512,
};

const byScoreThenId = (a: [ActionId, number], b: [ActionId, number]): number => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);

/**
 * The parts of a multi-part request: split at sentence punctuation, semicolons, line breaks, commas, "and" and
 * "then". One-word fragments are dropped. Empty when there are fewer than two parts.
 */
export function splitClauses(query: string): string[] {
  const parts = query
    .split(/\n|;|[.!?](?=\s|$)|,\s|\s(?:and|then)\s/i)
    .map((p) => p.trim().replace(/^(?:(?:and|then)\s+)+/i, ''))
    .filter((p) => /\S\s+\S/.test(p));
  const unique = [...new Map(parts.map((p) => [p.toLowerCase(), p])).values()];
  return unique.length > 1 ? unique : [];
}

interface Ranking { fused: Map<ActionId, number>; bmRank: Map<ActionId, number>; embRank: Map<ActionId, number>; ranked: ActionId[] }

/** Indexes every action once (BM25 + embeddings) and returns a retriever that picks candidates for a request, with no model call. */
export async function createRetriever(opts: CreateRetrieverOptions): Promise<Retriever> {
  const cfg: RetrieverConfig = {
    ...DEFAULT_CONFIG,
    cacheDir: defaultCacheDir(),
    ...opts.config,
    boosts: { ...DEFAULT_CONFIG.boosts, ...opts.config?.boosts },
  };
  const { registry } = opts;
  const actions = registry.actions();
  const defs = new Map<ActionId, ActionDef>(actions.map((a) => [a.id, a]));
  const paraphrases = opts.paraphrases ?? {};

  const cards = buildCards(registry, paraphrases);
  const ms = new MiniSearch({
    idField: 'id',
    fields: ['name', 'synonyms', 'paraphrases', 'description', 'module', 'useWhen', 'inputs'],
    searchOptions: { boost: cfg.boosts, fuzzy: cfg.fuzzy, prefix: cfg.prefix, combineWith: 'OR' },
  });
  ms.addAll(cards);

  const embedder: Embedder | null = opts.embedder === undefined ? createTransformersEmbedder() : opts.embedder;
  let index: VectorIndex | undefined;
  if (embedder) {
    index = (await buildVectorIndex(vectorTexts(actions, paraphrases), embedder, cfg.cacheDir)).index;
  }

  const embedQueries = embedder && cachedEmbed(embedder, cfg.queryCacheSize);

  let last: Timings = { bm25: 0, embed: 0, fuse: 0 };
  const retriever: Retriever = {
    get lastTimings(): Timings { return last; },
    async retrieve(query: string, o: RetrieveOptions = {}): Promise<Retrieved[]> {
      const k = o.k ?? cfg.defaultK;
      const timings: Timings = { bm25: 0, embed: 0, fuse: 0 };

      const mh = new Set(o.moduleHints ?? []);
      const eh = new Set(o.entityHints ?? []);
      /** Hybrid ranking of one text; `vector` is its embedding, when there is an embedder. */
      const rank = (text: string, vector: Float32Array | undefined, hinted = true): Ranking => {
        let t = performance.now();
        const bm = ms.search(text, {}).map((r): [ActionId, number] => [r.id as ActionId, r.score]).sort(byScoreThenId).slice(0, cfg.fusionDepth);
        timings.bm25 += performance.now() - t;

        let emb: [ActionId, number][] = [];
        if (vector && index) {
          t = performance.now();
          emb = [...maxSimilarity(index, vector)].sort(byScoreThenId).slice(0, cfg.fusionDepth);
          timings.embed += performance.now() - t;
        }

        t = performance.now();
        const bmRank = new Map(bm.map(([id], i) => [id, i + 1]));
        const embRank = new Map(emb.map(([id], i) => [id, i + 1]));
        const fused = new Map<ActionId, number>();
        for (const r of [bmRank, embRank]) for (const [id, n] of r) fused.set(id, (fused.get(id) ?? 0) + 1 / (cfg.rrfK + n));
        for (const [id, s] of fused) {
          const d = defs.get(id);
          if (!d) continue;
          let m = 1;
          if (hinted && mh.has(d.moduleId)) m *= cfg.moduleBoost;
          if (eh.has(d.entity)) m *= cfg.entityBoost;
          fused.set(id, s * m);
        }
        const ranked = [...fused].filter(([id]) => defs.has(id)).sort(byScoreThenId).map(([id]) => id);
        timings.fuse += performance.now() - t;
        return { fused, bmRank, embRank, ranked };
      };
      const embed = async (texts: string[]): Promise<Float32Array[]> => {
        if (!embedder || !embedQueries || !index || texts.length === 0) return [];
        const t = performance.now();
        // One text per call: a quantised model's vector shifts with the batch it shares, enough to swap close
        // neighbours, so a clause must rank exactly as it would on its own (D-59).
        const vectors: Float32Array[] = [];
        for (const x of texts) vectors.push(...await embedQueries([(embedder.queryPrefix ?? '') + x]));
        timings.embed += performance.now() - t;
        return vectors;
      };

      // the whole query is embedded on its own, so its ranking does not depend on whether it has clauses
      const { fused, bmRank, embRank, ranked } = rank(query, (await embed([query]))[0]);
      const clauses = cfg.clauseHits > 0 && k >= cfg.clauseMinK ? splitClauses(query) : [];
      const vectors = await embed(clauses);
      // A clause is ranked on its own words only: triage's module hints often miss one part of a multi-part request,
      // and boosting the hinted modules inside every clause pushed that part's action out (D-56).
      const perClause = clauses.map((c, i) => rank(c, vectors[i], false).ranked);

      const t = performance.now();
      const out: Retrieved[] = [];
      const chosen = new Set<ActionId>();
      const perModule = new Map<string, number>();
      const make = (id: ActionId, reason: Retrieved['reason']): Retrieved => {
        const r: Retrieved = { id, score: fused.get(id) ?? 0, reason };
        const b = bmRank.get(id);
        const e = embRank.get(id);
        if (b !== undefined) r.bm25Rank = b;
        if (e !== undefined) r.embRank = e;
        return r;
      };
      const take = (id: ActionId): void => {
        const mod = defs.get(id)!.moduleId;
        const n = perModule.get(mod) ?? 0;
        if (chosen.has(id) || n >= cfg.maxPerModule) return;
        perModule.set(mod, n + 1);
        chosen.add(id);
        out.push(make(id, 'ranked'));
      };
      // Every clause's best hits first (all first places, then all second places), so no part of a request is
      // crowded out: first places may take all of k, later places half of it; the whole query's ranking fills the rest.
      for (let place = 0; place < cfg.clauseHits; place++) {
        for (const list of perClause) {
          const id = list[place];
          if (id !== undefined && out.length < (place === 0 ? k : Math.floor(k / 2))) take(id);
        }
      }
      for (const id of ranked) {
        if (out.length >= k) break;
        take(id);
      }
      out.sort((a, b) => byScoreThenId([a.id, a.score], [b.id, b.score]));

      // Overlap expansion: look-alikes from the same overlap group, best fused score first.
      const ignore = new Set(cfg.overlapIgnore);
      const overlapCap = Math.floor(k * (k >= cfg.clauseMinK ? cfg.plannerOverlapCapFraction : cfg.overlapCapFraction));
      let overlapAdded = 0;
      const selected = out.slice();
      for (const sel of selected) {
        const g = defs.get(sel.id)!.overlapGroup;
        if (!g || ignore.has(g)) continue;
        const mates = actions
          .filter((a) => a.overlapGroup === g && !chosen.has(a.id))
          .map((a): [ActionId, number] => [a.id, fused.get(a.id) ?? 0])
          .sort(byScoreThenId);
        let added = 0;
        for (const [id] of mates) {
          if (added >= cfg.overlapPerAction || overlapAdded >= overlapCap) break;
          chosen.add(id);
          out.push(make(id, 'overlap'));
          added++;
          overlapAdded++;
        }
        if (overlapAdded >= overlapCap) break;
      }

      // Needs expansion: lookups the selected actions usually depend on, and theirs in turn (D-45: two levels,
      // e.g. assign owner → team workload → find the team). Each level has its own cap.
      // In the planner's lists a selected write's own lookups are never cut by the cap (D-59).
      const uncapped = (id: ActionId, level: number): boolean =>
        cfg.writeNeedsUncapped && level === 0 && k >= cfg.clauseMinK && defs.get(id)!.risk !== 'read';
      let frontier = out.slice();
      for (const [level, cap] of [cfg.needsCap, cfg.needsCap2].entries()) {
        const next: typeof out = [];
        let counted = 0;
        for (const sel of frontier) {
          const free = uncapped(sel.id, level);
          for (const n of defs.get(sel.id)!.needs ?? []) {
            if (!free && counted >= cap) break;
            if (chosen.has(n) || !defs.has(n)) continue;
            if (!free) counted++;
            chosen.add(n);
            const hit = make(n, 'needs');
            out.push(hit);
            next.push(hit);
          }
        }
        frontier = next;
      }
      timings.fuse += performance.now() - t;
      last = timings;
      return out;
    },
  };
  return retriever;
}
