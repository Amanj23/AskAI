import { mkdtempSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { LlmRequest, LlmResponse } from '../types.ts';
import { createAnthropicClient, extractJson, jsonInstruction, type AnthropicLike } from './anthropic.ts';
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
  it('asks for JSON in the system prompt (no forced tool, no sampling params), parses it from text, maps usage', async () => {
    // D-33: Sonnet 5.5 rejects forced tool use and every current model rejects temperature/top_p/top_k with a 400.
    const { client, calls } = fake(
      [delta({ type: 'text_delta', text: '{"a":' }), delta({ type: 'text_delta', text: '1}' })],
      [{ type: 'thinking', thinking: '' }, { type: 'text', text: '{"a":1}' }],
    );
    const partials: string[] = [];
    const r = await createAnthropicClient({ client }).complete(req({ outputSchema: { type: 'object' }, onPartialJson: (s) => partials.push(s) }));
    const p = calls[0]!;
    expect(p.system).toEqual([{ type: 'text', text: 'sys' + jsonInstruction({ type: 'object' }), cache_control: { type: 'ephemeral' } }]);
    expect(p.tools).toBeUndefined();
    expect(p.tool_choice).toBeUndefined();
    for (const k of ['temperature', 'top_p', 'top_k']) expect(p).not.toHaveProperty(k);
    expect(r.json).toEqual({ a: 1 });
    expect(r.text).toBe('{"a":1}');
    expect(r.usage).toEqual({ inputTokens: 7, outputTokens: 9, cacheReadTokens: 11, cacheWriteTokens: 0 });
    expect(partials).toEqual(['{"a":', '{"a":1}']);
    expect(r.firstTokenMs).toBeGreaterThanOrEqual(0);
    expect(r.durationMs).toBeGreaterThanOrEqual(r.firstTokenMs!);
  });

  it('turns up-front thinking off per model unless asked for adaptive', async () => {
    const run = async (model: string, thinking?: 'off' | 'adaptive') => {
      const { client, calls } = fake([], [{ type: 'text', text: 'ok' }]);
      await createAnthropicClient({ client, ...(thinking ? { thinking } : {}) }).complete(req({ model }));
      return calls[0]!.thinking;
    };
    expect(await run('claude-haiku-5-5')).toEqual({ type: 'disabled' });
    expect(await run('claude-sonnet-5-5')).toEqual({ type: 'between_tools' });
    expect(await run('claude-opus-5-5')).toBeUndefined(); // cannot be turned off: leave the default
    expect(await run('claude-sonnet-5-5', 'adaptive')).toBeUndefined();
  });

  it('extractJson tolerates fences and stray text, and gives undefined for no JSON', () => {
    expect(extractJson('```json\n{"type":"plan","n":[1,2]}\n```')).toEqual({ type: 'plan', n: [1, 2] });
    expect(extractJson('Here you go: {"a":{"b":1}} done')).toEqual({ a: { b: 1 } });
    expect(extractJson('no json here')).toBeUndefined();
    expect(extractJson('{"broken": ')).toBeUndefined();
  });

  it('extractJson takes the last object when a reply restates its answer', () => {
    const plan = '{"type":"plan","plan":{"intent":"a } in { a string \\" here","steps":[{"id":"s1"}]}}';
    const reply = `\`\`\`json\n${plan}\n\`\`\`\nCorrecting format: the output must be exactly one JSON object with no fences.\n${plan.replace('"s1"', '"s2"')}`;
    expect(extractJson(reply)).toMatchObject({ type: 'plan', plan: { steps: [{ id: 's2' }] } });
    expect(extractJson('Use {name} as the field. {"a":1} Done {not json}.')).toEqual({ a: 1 });
    expect(extractJson('{"plan":{"steps":[{"id":"s1"}]')).toBeUndefined(); // cut off: no inner object stands in
    expect(extractJson('a stray { brace\n{"a":2}')).toEqual({ a: 2 });
  });

  it('sends no cache_control when caching is off', async () => {
    const { client, calls } = fake([], [{ type: 'text', text: 'ok' }]);
    await createAnthropicClient({ client, cache: false }).complete(req());
    expect(calls[0]!.system).toEqual([{ type: 'text', text: 'sys' }]);
  });

  it('returns text without schema and adds no JSON instruction', async () => {
    const { client, calls } = fake([delta({ type: 'text_delta', text: 'hel' }), delta({ type: 'text_delta', text: 'lo' })], [{ type: 'text', text: 'hello' }]);
    const partials: string[] = [];
    const r = await createAnthropicClient({ client }).complete(req({ onPartialJson: (s) => partials.push(s) }));
    expect(r.text).toBe('hello');
    expect(r.json).toBeUndefined();
    expect(calls[0]!.system).toEqual([{ type: 'text', text: 'sys', cache_control: { type: 'ephemeral' } }]);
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

  it('finds a recording whose prompt has the same lines in another order, never one of another purpose', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cass-'));
    const recorded = req({ messages: [{ role: 'user', content: 'ACTIONS\n- M30.A07 Cancel\n- M24.A07 Cancel\nUSER: cancel it' }] });
    const r1 = await withRecording(createScriptedClient([resp('{"x":1}', { x: 1 })]), dir).complete(recorded);
    const swapped = req({ messages: [{ role: 'user', content: 'ACTIONS\n- M24.A07 Cancel\n- M30.A07 Cancel\nUSER: cancel it' }] });
    expect(await createReplayClient(dir).complete(swapped)).toEqual({ ...r1, replayed: true });
    // a recording of another kind of call is never used, even as the fallback by position
    const otherPurpose = req({ purpose: 'planner', messages: [{ role: 'user', content: 'ACTIONS\n- M24.A07 Cancel\nUSER: cancel it' }] });
    await expect(createReplayClient(dir).complete(otherPurpose)).rejects.toThrow(/no recording/);
  });

  it('falls back to call position within the run, counting every call, and uses only the latest attempt', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cass-'));
    const rec = (text: string, content: string, purpose: LlmRequest['purpose'], at: number) => {
      const file = join(dir, `${text}.json`);
      writeFileSync(file, JSON.stringify({ request: { ...req({ purpose, messages: [{ role: 'user', content }] }) }, response: { text, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }, model: 'm', durationMs: 1 } }));
      utimesSync(file, at, at);
    };
    rec('old-attempt', 'x', 'triage', 1_000); // an interrupted attempt, an hour earlier
    rec('t1', 'turn 1', 'triage', 5_000); rec('t2', 'turn 2', 'triage', 5_005);
    const replay = createReplayClient(dir);
    // turn 1 matches by position (its prompt differs here), turn 2 too: the count includes every call
    expect((await replay.complete(req({ messages: [{ role: 'user', content: 'turn 1, other candidates' }] }))).text).toBe('t1');
    expect((await replay.complete(req({ messages: [{ role: 'user', content: 'turn 2, other candidates' }] }))).text).toBe('t2');
    await expect(replay.complete(req({ messages: [{ role: 'user', content: 'a third call' }] }))).rejects.toThrow(/no recording/);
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
