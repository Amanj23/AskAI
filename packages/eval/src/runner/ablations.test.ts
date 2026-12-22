import { describe, expect, it } from 'vitest';
import { createScriptedClient, type LlmRequest } from '@askai/core';
import { ABLATIONS } from './ablations.ts';

const usage = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };
const verdict = { route: 'direct', searchQuery: 'q', plan: { intent: 'x', steps: [] } };
const req = (purpose: LlmRequest['purpose']): LlmRequest => ({ model: 'm', system: 's', messages: [], maxTokens: 1, purpose });

describe('ablations', () => {
  it('fast path off turns a direct verdict into a planner request, and leaves other calls alone', async () => {
    const reply = { text: JSON.stringify(verdict), json: verdict, usage, model: 'm', durationMs: 1 };
    const llm = ABLATIONS['fastpath-off']!.wrap!(createScriptedClient([reply, reply]));
    expect((await llm.complete(req('triage'))).json).toEqual({ route: 'complex', searchQuery: 'q' });
    expect((await llm.complete(req('planner'))).json).toEqual(verdict);
  });

  it('strong-triage uses the strong model for both tiers', () => {
    expect(ABLATIONS['strong-triage']!.models!({ fast: 'f', strong: 's' })).toEqual({ fast: 's', strong: 's' });
  });
});
