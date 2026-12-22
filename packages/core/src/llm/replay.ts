import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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

export function cassetteKey(r: LlmRequest): string {
  const { model, system, messages, outputSchema, temperature } = r;
  return createHash('sha256').update(stable({ model, system, messages, outputSchema, temperature: temperature ?? 0 })).digest('hex').slice(0, 24);
}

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

export function createReplayClient(dir: string): LlmClient {
  return {
    async complete(req) {
      const key = cassetteKey(req);
      const file = join(dir, `${key}.json`);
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
