/** The ablations of A-19 as switches on the agent config, the models or the LLM client. B1 only. */
import { join } from 'node:path';
import {
  createAnthropicClient, createReplayClient, defaultCassetteDir, withRecording,
  type AgentDeps, type LlmClient,
} from '@askai/core';

export interface Ablation {
  config?: AgentDeps['config'];
  models?: (m: AgentDeps['models']) => AgentDeps['models'];
  wrap?: (llm: LlmClient) => LlmClient;
  cache?: false;
}

/** Fast path off: a "direct" triage verdict is turned into "complex", so the planner always plans. */
const noFastPath = (inner: LlmClient): LlmClient => ({
  async complete(req) {
    const r = await inner.complete(req);
    const json = r.json as { route?: unknown; plan?: unknown } | undefined;
    if (req.purpose !== 'triage' || json?.route !== 'direct') return r;
    const rest = { ...json, route: 'complex', plan: undefined };
    return { ...r, json: JSON.parse(JSON.stringify(rest)) as unknown, text: JSON.stringify(rest) };
  },
});

export const ABLATIONS: Record<string, Ablation> = {
  'cache-off': { cache: false },
  'fastpath-off': { wrap: noFastPath },
  'strong-triage': { models: (m) => ({ fast: m.strong, strong: m.strong }) },
  'replan-0': { config: { maxReplans: 0 } },
  'replan-1': { config: { maxReplans: 1 } },
  'replan-2': { config: { maxReplans: 2 } },
};

/** Like createLlmClientFromEnv, with caching optionally off and its own cassettes (same request, different usage). */
export function llmFor(a: Ablation | undefined): LlmClient {
  const mode = process.env.LLM_MODE ?? 'live';
  const cache = a?.cache ?? true;
  const dir = cache ? defaultCassetteDir() : join(defaultCassetteDir(), 'cache-off');
  if (mode !== 'live' && mode !== 'record' && mode !== 'replay') throw new Error(`unknown LLM_MODE "${mode}" (expected live | record | replay)`);
  const base = mode === 'replay' ? createReplayClient(dir)
    : mode === 'record' ? withRecording(createAnthropicClient({ cache }), dir)
      : createAnthropicClient({ cache });
  return a?.wrap?.(base) ?? base;
}
