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

describe('recordings kept per scenario-run (D-50)', () => {
  it('names one folder per scenario and run, and replay reads only that folder', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { cassetteKey } = await import('@askai/core');
    const { llmFor, runCassetteDir } = await import('./ablations.ts');
    const root = mkdtempSync(join(tmpdir(), 'cas-'));
    expect(runCassetteDir(root, 'test', 'b1', undefined, 'llm', 'test-direct-01', 2)).toBe(join(root, 'test', 'b1', 'llm', 'test-direct-01#2'));
    expect(runCassetteDir(root, 'dev', 'b1', 'strong-triage', 'llm', 'x', 1)).toBe(join(root, 'dev', 'b1-strong-triage', 'llm', 'x#1'));
    const req = { model: 'claude-haiku-5-5', system: 's', messages: [{ role: 'user' as const, content: 'same request' }], maxTokens: 10, purpose: 'triage' as const };
    for (const [run, text] of [[1, 'first answer'], [2, 'second answer']] as const) {
      const dir = runCassetteDir(root, 'dev', 'b1', undefined, 'llm', 'a', run);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${cassetteKey(req)}.json`), JSON.stringify({ request: req, response: { text, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }, model: req.model, durationMs: 1 } }));
    }
    const prev = process.env.LLM_MODE; process.env.LLM_MODE = 'replay';
    try {
      const one = await llmFor(undefined, runCassetteDir(root, 'dev', 'b1', undefined, 'llm', 'a', 1)).complete(req);
      const two = await llmFor(undefined, runCassetteDir(root, 'dev', 'b1', undefined, 'llm', 'a', 2)).complete(req);
      expect([one.text, two.text]).toEqual(['first answer', 'second answer']); // the same request, each run's own answer
    } finally { if (prev === undefined) delete process.env.LLM_MODE; else process.env.LLM_MODE = prev; }
  });
});
