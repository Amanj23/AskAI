import type { ActionId, Registry } from '../types.ts';

/** Turns texts into L2-normalised vectors. Inject a fake in tests. */
export interface Embedder {
  embed(texts: string[]): Promise<Float32Array[]>;
  /** Stable model identifier; when set, action vectors are cached on disk keyed by it. */
  readonly id?: string;
  /** Prefix prepended to queries (not to documents), e.g. the bge retrieval instruction. */
  readonly queryPrefix?: string;
}

export interface RetrieverConfig {
  /** MiniSearch field boosts. */
  boosts: Record<CardField, number>;
  fuzzy: number;
  prefix: boolean;
  /** RRF constant. */
  rrfK: number;
  /** How many of each ranking feed the fusion. */
  fusionDepth: number;
  moduleBoost: number;
  entityBoost: number;
  defaultK: number;
  /** Top hits each clause of a multi-part query is guaranteed, within half of k; 0 ranks the whole query only. */
  clauseHits: number;
  /** Smaller lists (the triage candidates) are ranked on the whole query only: clause slots cost them recall. */
  clauseMinK: number;
  maxPerModule: number;
  /** Look-alikes added per selected action. */
  overlapPerAction: number;
  /** Overlap groups that are too generic to expand. */
  overlapIgnore: string[];
  /** Cap on total overlap additions, as a fraction of k. */
  overlapCapFraction: number;
  /** The same cap for lists of at least clauseMinK (the planner's), where many parts each need their look-alikes (D-59). */
  plannerOverlapCapFraction: number;
  needsCap: number;
  /**
   * In lists of at least clauseMinK (the planner's), every selected write action gets all of its declared lookups,
   * outside needsCap (D-59): a write without its lookup cannot be planned. Reads' lookups stay capped.
   */
  writeNeedsUncapped: boolean;
  /** Second-level needs (needs of needs), D-45. */
  needsCap2: number;
  /** Embedding cache directory; null disables disk caching. Default: <repo>/.cache/embeddings. */
  cacheDir: string | null;
  /** Query embedding calls kept in memory; 0 turns the cache off. */
  queryCacheSize: number;
}

export type CardField = 'name' | 'synonyms' | 'paraphrases' | 'description' | 'module' | 'useWhen' | 'inputs';

export interface ActionCard {
  id: ActionId;
  name: string;
  synonyms: string;
  paraphrases: string;
  description: string;
  module: string;
  useWhen: string;
  inputs: string;
}

export interface Retrieved {
  id: ActionId;
  score: number;
  reason: 'ranked' | 'overlap' | 'needs';
  bm25Rank?: number;
  embRank?: number;
}

export interface RetrieveOptions {
  k?: number;
  moduleHints?: string[];
  entityHints?: string[];
}

export interface Timings {
  bm25: number;
  embed: number;
  fuse: number;
}

export interface Retriever {
  retrieve(query: string, o?: RetrieveOptions): Promise<Retrieved[]>;
  readonly lastTimings: Timings;
}

export interface CreateRetrieverOptions {
  registry: Registry<unknown>;
  paraphrases?: Record<string, string[]>;
  /** undefined = default local bge-small; null = BM25 only. */
  embedder?: Embedder | null;
  config?: Partial<RetrieverConfig>;
}
