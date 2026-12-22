import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { LlmRequest, LlmResponse } from '../types.ts';
import { createAnthropicClient, type AnthropicLike } from './anthropic.ts';
import { createReplayClient, withRecording } from './replay.ts';
import { createScriptedClient } from './scripted.ts';

const usage = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 3 };
const resp = (text: string, json?: unknown): LlmResponse => ({ text, json, usage, model: 'claude-haiku-5-5', durationMs: 12, firstTokenMs: 4 });
const req = (over: Partial<LlmRequest> = {}): LlmRequest => ({ model: 'claude-haiku-5-5', system: 'sys', messages: [{ role: 'user', content: 'hi' }], maxTokens: 100, purpose: 'triage', ...over });

function fake(events: unknown[], content: unknown[]) {
  const calls: Record<string, unknown>[] = [];
  const client = {
    messages: {
      stream(params: Record<string, unknown>) {
        calls.push(params);
        return {
          async *[Symbol.asyncIterator]() { for (const e of events) yield e; },
          finalMessage: async () => ({ model: 'claude-haiku-5-5', content, usage: { input_tokens: 7, output_tokens: 9, cache_read_input_tokens: 11, cache_creation_input_tokens: null } }),
        };
      },
    },
  } as unknown as AnthropicLike;
  return { client, calls };
}
const delta = (d: unknown) => ({ type: 'content_block_delta', index: 0, delta: d });

describe('anthropic client', () => {
  it('forces a tool for schemas, caches system, extracts json, maps usage', async () => {
    const { client, calls } = fake(
      [delta({ type: 'input_json_delta', partial_json: '{"a":' }), delta({ type: 'input_json_delta', partial_json: '1}' })],
      [{ type: 'tool_use', name: 'respond', input: { a: 1 } }],
    );
    const partials: string[] = [];
    const r = await createAnthropicClient({ client }).complete(req({ outputSchema: { type: 'object' }, onPartialJson: (s) => partials.push(s) }));
    const p = calls[0]!;
    expect(p.system).toEqual([{ type: 'text', text: 'sys', cache_control: { type: 'ephemeral' } }]);
    expect(p.tool_choice).toEqual({ type: 'tool', name: 'respond' });
    expect(p.temperature).toBe(0);
    expect((p.tools as { name: string; input_schema: unknown }[])[0]).toMatchObject({ name: 'respond', input_schema: { type: 'object' } });
    expect(r.json).toEqual({ a: 1 });
    expect(r.text).toBe('{"a":1}');
    expect(r.usage).toEqual({ inputTokens: 7, outputTokens: 9, cacheReadTokens: 11, cacheWriteTokens: 0 });
    expect(partials).toEqual(['{"a":', '{"a":1}']);
    expect(r.firstTokenMs).toBeGreaterThanOrEqual(0);
    expect(r.durationMs).toBeGreaterThanOrEqual(r.firstTokenMs!);
  });

  it('sends no cache_control when caching is off', async () => {
    const { client, calls } = fake([], [{ type: 'text', text: 'ok' }]);
    await createAnthropicClient({ client, cache: false }).complete(req());
    expect(calls[0]!.system).toEqual([{ type: 'text', text: 'sys' }]);
  });

  it('returns text without schema and sends no tools', async () => {
    const { client, calls } = fake([delta({ type: 'text_delta', text: 'hel' }), delta({ type: 'text_delta', text: 'lo' })], [{ type: 'text', text: 'hello' }]);
    const partials: string[] = [];
    const r = await createAnthropicClient({ client }).complete(req({ onPartialJson: (s) => partials.push(s) }));
    expect(r.text).toBe('hello');
    expect(r.json).toBeUndefined();
    expect(calls[0]!.tools).toBeUndefined();
    expect(partials).toEqual(['hel', 'hello']);
  });

  it.skipIf(!process.env.ANTHROPIC_API_KEY)('live smoke', async () => {
    const r = await createAnthropicClient().complete(req({
      system: 'Answer briefly.',
      messages: [{ role: 'user', content: 'Capital of France? Population in millions (approx)?' }],
      outputSchema: { type: 'object', properties: { capital: { type: 'string' }, millions: { type: 'number' } }, required: ['capital', 'millions'] },
    }));
    expect(r.json).toHaveProperty('capital');
  });
});

describe('record / replay', () => {
  it('round-trips and omits credentials', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cass-'));
    const inner = createScriptedClient([resp('{"x":1}', { x: 1 })]);
    const r1 = await withRecording(inner, dir).complete(req({ outputSchema: { type: 'object' } }));
    const partials: string[] = [];
    const r2 = await createReplayClient(dir).complete(req({ outputSchema: { type: 'object' }, onPartialJson: (s) => partials.push(s) }));
    expect(r2).toEqual({ ...r1, replayed: true });
    expect(partials).toEqual(['{"x":1}']);
    const file = readFileSync(join(dir, readdirSync(dir)[0]!), 'utf8').toLowerCase();
    expect(file).not.toMatch(/api[-_ ]?key|authorization|x-api/);
  });

  it('names key and purpose when a cassette is missing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cass-'));
    await expect(createReplayClient(dir).complete(req({ purpose: 'planner' }))).rejects.toThrow(/no recording for [0-9a-f]{24} \(purpose: planner\).*LLM_MODE=record/);
  });
});

describe('scripted client', () => {
  it('returns in order, records calls, throws when exhausted', async () => {
    const c = createScriptedClient([resp('a'), (r) => resp(`echo:${r.purpose}`)]);
    expect((await c.complete(req())).text).toBe('a');
    expect((await c.complete(req({ purpose: 'summary' }))).text).toBe('echo:summary');
    expect(c.calls.map((x) => x.purpose)).toEqual(['triage', 'summary']);
    await expect(c.complete(req())).rejects.toThrow(/exhausted/);
  });
});
