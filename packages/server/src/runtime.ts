/**
 * Composition root: one place that builds store + registry + retriever + LLM client + agent.
 * The HTTP server, the CLI and the eval runner all start from here, so they run the same agent.
 */
import {
  createAgent, createLlmClientFromEnv, createRetriever, createTransformersEmbedder,
  type AgentDeps, type AgentEvent, type ChangeRecorder, type Changes, type HandlerContext, type LlmClient, type Registry, type Retriever,
  type SessionContext, type TraceSpan, type TurnInput,
} from '@askai/core';
import { createRegistry, loadParaphrases, withFaults, type Fault } from '@askai/catalog';
import { createSeededStore, type AuditEntry, type Store } from '@askai/store';

export interface RuntimeOptions {
  seed?: number;
  now?: string;
  /** Defaults to the client chosen by LLM_MODE (live | record | replay). */
  llm?: LlmClient;
  /** 'local' = BM25 + bge-small embeddings (default); 'none' = BM25 only (no model download). */
  embeddings?: 'local' | 'none';
  faults?: readonly Fault[];
  traceSink?: (s: TraceSpan) => void;
  /** Reuse a retriever across runtimes (its index depends only on the catalog, not on store state). */
  retriever?: Retriever;
  /** Model ids; defaults come from FAST_MODEL / PLANNER_MODEL. Used by the eval ablations. */
  models?: AgentDeps['models'];
  /** Agent tuning switches (retrieval k, repair and replan caps, bulk threshold), over DEFAULT_AGENT_CONFIG. */
  config?: AgentDeps['config'];
  /** Wrap the registry, e.g. to observe handler calls. Applied after fault injection. */
  decorateRegistry?: (r: Registry<Store>) => Registry<Store>;
}

/**
 * What the runtime turns on unless told otherwise (D-54): the compact planner prompt, chosen on the dev set
 * (cost per request -29% at the same pass count). lean-plan and read-templates stay off.
 */
export const DEFAULT_AGENT_CONFIG: NonNullable<AgentDeps['config']> = { smallPrompt: true };

export interface Runtime {
  store: Store;
  registry: Registry<Store>;
  retriever: Retriever;
  llm: LlmClient;
  models: { fast: string; strong: string };
  newSession(id: string): SessionContext;
  makeContext(idempotencyKey?: string): HandlerContext;
  turn(session: SessionContext, input: TurnInput, emit: (e: AgentEvent) => void): Promise<void>;
}

const ADMIN = 'Priya Admin'; // A-16: single admin actor

const EXTERNAL = new Set(['sms', 'email', 'publish', 'payment']);
type Channel = Changes['external'][number]['channel'];
const obj = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? v as Record<string, unknown> : {});

/** Turn audit entries written during one call into the ledger's change lists; outbox inserts are external effects. */
export function changesFrom(entries: readonly AuditEntry[]): Changes {
  const c: Changes = { created: [], updated: [], deleted: [], external: [] };
  for (const e of entries) {
    if (e.op === 'insert') {
      c.created.push({ entity: e.entity, id: e.id });
      const channel = obj(e.after).channel;
      if (e.entity === 'outbox' && typeof channel === 'string' && EXTERNAL.has(channel)) c.external.push({ channel: channel as Channel, id: e.id });
    } else if (e.op === 'update') c.updated.push({ entity: e.entity, id: e.id, before: obj(e.before), after: obj(e.after) });
    else c.deleted.push({ entity: e.entity, id: e.id, before: obj(e.before) });
  }
  return c;
}

/**
 * A recorder that is safe for every caller of one store: calls queue up, so the audit entries appended while `fn` runs
 * belong to `fn` alone, even when several sessions write at once.
 */
export function createChangeRecorder(store: Pick<Store, 'audit'>): ChangeRecorder {
  let queue: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>) => {
    const run = queue.then(async () => {
      const from = store.audit.length;
      const value: T = await fn();
      return { value, changes: changesFrom(store.audit.slice(from)) };
    });
    queue = run.catch(() => undefined);
    return run;
  };
}

export const defaultModels = (): AgentDeps['models'] =>
  ({ fast: process.env.FAST_MODEL ?? 'claude-haiku-5-5', strong: process.env.PLANNER_MODEL ?? 'claude-sonnet-5-5' });

/** Retriever over the full catalog. Build once per process and pass it to createRuntime. */
export function createCatalogRetriever(embeddings: 'local' | 'none' = 'local'): Promise<Retriever> {
  return createRetriever({
    registry: createRegistry() as unknown as Registry<unknown>,
    paraphrases: loadParaphrases(),
    embedder: embeddings === 'local' ? createTransformersEmbedder() : null,
  });
}

/**
 * Runs one retrieval so a lazily loaded embedding model is in memory before the first real request. Returns the
 * milliseconds it took.
 */
export async function warmUp(retriever: Retriever): Promise<number> {
  const t0 = performance.now();
  await retriever.retrieve('warm up');
  return performance.now() - t0;
}

/** Wires the seeded store, the catalog, the retriever and the model client into an agent the server, CLI and evals share. */
export async function createRuntime(opts: RuntimeOptions = {}): Promise<Runtime> {
  const store = createSeededStore({ ...(opts.seed !== undefined ? { seed: opts.seed } : {}), ...(opts.now ? { now: opts.now } : {}) });
  const faulted = withFaults(createRegistry(), opts.faults ?? []);
  const registry = opts.decorateRegistry?.(faulted) ?? faulted;
  const retriever = opts.retriever ?? await createCatalogRetriever(opts.embeddings);
  const llm = opts.llm ?? createLlmClientFromEnv();
  const users = store.c('users').all();
  const admin = users.find((u) => u.name === ADMIN) ?? users.find((u) => u.role === 'admin');
  if (!admin) throw new Error(`seed has no admin user (expected "${ADMIN}")`);
  const actor = { userId: admin.id, name: admin.name, role: admin.role };

  const recordChanges = createChangeRecorder(store);
  const makeContext = (idempotencyKey?: string): HandlerContext =>
    ({ store, clock: store.clock, actor, ...(idempotencyKey ? { idempotencyKey } : {}) }) as HandlerContext;

  const models = opts.models ?? defaultModels();
  const agent = createAgent({
    registry: registry as unknown as Registry, retriever, llm, clock: store.clock,
    models,
    makeContext, recordChanges, ...(opts.traceSink ? { traceSink: opts.traceSink } : {}), config: { ...DEFAULT_AGENT_CONFIG, ...opts.config },
  });
  return { store, registry, retriever, llm, models, makeContext, newSession: agent.newSession, turn: agent.turn };
}
