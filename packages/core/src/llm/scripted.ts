import type { LlmClient, LlmRequest, LlmResponse } from '../types.ts';

export type ScriptEntry = LlmResponse | ((req: LlmRequest) => LlmResponse);

/** Test double: returns scripted responses in order and records the requests it saw. */
export function createScriptedClient(script: ScriptEntry[]): LlmClient & { calls: LlmRequest[] } {
  const calls: LlmRequest[] = [];
  return {
    calls,
    async complete(req) {
      const entry = script[calls.length];
      calls.push(req);
      if (!entry) throw new Error(`scripted LLM client exhausted after ${script.length} responses (purpose: ${req.purpose})`);
      return typeof entry === 'function' ? entry(req) : entry;
    },
  };
}
