import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LlmClient, LlmRequest, LlmResponse } from '../types.ts';
import { repoRoot } from '../util/root.ts';
import { createAnthropicClient } from './anthropic.ts';

export function defaultCassetteDir(): string {
  return join(repoRoot(), 'bench', 'cassettes');
}

/** Recursively key-sorted JSON so the hash is independent of property order. */
function stable(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1)))
      : x,
  );
}

/** The recording key: a hash of everything that shapes the model's reply. */
export function cassetteKey(r: LlmRequest): string {
  const { model, system, messages, outputSchema, temperature } = r;
  return createHash('sha256').update(stable({ model, system, messages, outputSchema, temperature: temperature ?? 0 })).digest('hex').slice(0, 24);
}

/**
 * The same key with every prompt's lines sorted: equal when two requests hold the same lines in another order. Local
 * embedding scores differ in the last digits between CPUs, which can swap two near-tied candidates, so a recording made
 * on one machine is still found on another.
 */
export function orderFreeKey(r: Pick<LlmRequest, 'model' | 'system' | 'messages' | 'outputSchema' | 'temperature'>): string {
  const lines = (t: string): string[] => t.split('\n').sort();
  const messages = r.messages.map((m) => ({ role: m.role, lines: lines(typeof m.content === 'string' ? m.content : JSON.stringify(m.content)) }));
  return createHash('sha256').update(stable({ model: r.model, system: lines(r.system), messages, outputSchema: r.outputSchema, temperature: r.temperature ?? 0 })).digest('hex').slice(0, 24);
}

/** Wraps a live client and saves every request and reply to `dir`, without credentials. */
export function withRecording(inner: LlmClient, dir: string): LlmClient {
  return {
    async complete(req) {
      const response = await inner.complete(req);
      mkdirSync(dir, { recursive: true });
      const { model, system, messages, outputSchema, temperature, purpose } = req;
      writeFileSync(join(dir, `${cassetteKey(req)}.json`), JSON.stringify({ request: { model, system, messages, outputSchema, temperature, purpose }, response }, null, 2));
      return response;
    },
  };
}

/** Calls within one scenario run are seconds apart (a run takes under 3 minutes); a longer gap means a rerun. */
const RERUN_GAP_MS = 10 * 60_000;

/**
 * A folder's recordings in the order they were made, grouped by purpose: the fallback for replay on another machine.
 * A cassette folder holds one scenario run, so the nth planner call gets the run's nth planner reply. Search can pick
 * a slightly different candidate list on another CPU, which changes the prompt but not the recorded reply. A run
 * rerun later (after an interrupted batch) leaves two attempts in one folder; only the latest one is used.
 */
export function orderedRecordings(dir: string, purposeOf: (request: unknown) => string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (!existsSync(dir)) return out;
  const files = readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => join(dir, f));
  files.sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs || (a < b ? -1 : 1));
  let first = 0;
  for (let i = 1; i < files.length; i++) if (statSync(files[i]!).mtimeMs - statSync(files[i - 1]!).mtimeMs > RERUN_GAP_MS) first = i;
  for (const f of files.slice(first)) {
    const p = purposeOf((JSON.parse(readFileSync(f, 'utf8')) as { request: unknown }).request);
    out.set(p, [...out.get(p) ?? [], f]);
  }
  return out;
}

/** Answers from recordings in `dir`: by exact request, then by the same lines reordered, then by call position. */
export function createReplayClient(dir: string): LlmClient {
  let index: Map<string, string> | undefined;
  const byOrderFree = (): Map<string, string> => {
    index ??= new Map(existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => {
      const { request } = JSON.parse(readFileSync(join(dir, f), 'utf8')) as { request: LlmRequest };
      return [orderFreeKey(request), join(dir, f)] as const;
    }) : []);
    return index;
  };
  // Last resort, for another machine: the run's nth recording of the same purpose (see orderedRecordings).
  let byPurpose: Map<string, string[]> | undefined;
  const calls = new Map<string, number>(); // every call counts, however it was matched
  const nthOf = (purpose: string | undefined, n: number): string | undefined => {
    byPurpose ??= orderedRecordings(dir, (r) => (r as { purpose?: string }).purpose ?? '');
    return byPurpose.get(purpose ?? '')?.[n];
  };
  return {
    async complete(req) {
      const key = cassetteKey(req);
      const n = calls.get(req.purpose ?? '') ?? 0;
      calls.set(req.purpose ?? '', n + 1);
      let file = join(dir, `${key}.json`);
      if (!existsSync(file)) file = byOrderFree().get(orderFreeKey(req)) ?? file; // same lines, near-ties reordered
      if (!existsSync(file)) file = nthOf(req.purpose, n) ?? file; // same call position in this recorded run
      if (!existsSync(file)) throw new Error(`no recording for ${key} (purpose: ${req.purpose}) (not recorded yet); run with LLM_MODE=record and a key`);
      const { response } = JSON.parse(readFileSync(file, 'utf8')) as { response: LlmResponse };
      req.onPartialJson?.(response.text);
      return { ...response, replayed: true };
    },
  };
}

/** LLM_MODE = live (default) | record | replay. */
export function createLlmClientFromEnv(opts: { cassetteDir?: string } = {}): LlmClient {
  const dir = opts.cassetteDir ?? defaultCassetteDir();
  const mode = process.env.LLM_MODE ?? 'live';
  const live = (): LlmClient => createAnthropicClient({ thinking: process.env.LLM_THINKING === 'adaptive' ? 'adaptive' : 'off' });
  if (mode === 'replay') return createReplayClient(dir);
  if (mode === 'record') return withRecording(live(), dir);
  if (mode === 'live') return live();
  throw new Error(`unknown LLM_MODE "${mode}" (expected live | record | replay)`);
}
