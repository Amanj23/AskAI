import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createScriptedClient } from '../llm/scripted.ts';
import type { LlmResponse, TraceSpan } from '../types.ts';
import { costUsd, loadPricing } from './cost.ts';
import { createTracer, jsonlSink } from './tracer.ts';

const r = (model: string, usage: LlmResponse['usage']): LlmResponse => ({ text: '', usage, model, durationMs: 1, firstTokenMs: 1 });

describe('cost', () => {
  it('prices sonnet and haiku incl. cache tokens', () => {
    const u = { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 10000, cacheWriteTokens: 2000 };
    expect(costUsd('claude-sonnet-5-5', u)).toBeCloseTo((1000 * 2 + 10000 * 0.1 + 2000 * 2.5 + 500 * 10) / 1e6, 10);
    expect(costUsd('claude-haiku-5-5', u)).toBeCloseTo((1000 * 0.1 + 10000 * 0.01 + 2000 * 0.125 + 500 * 0.5) / 1e6, 10);
  });
  it('throws on unknown model', () => {
    expect(() => costUsd('nope', { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 })).toThrow(/nope/);
  });
});

describe('tracer', () => {
  const pricing = loadPricing();
  const z = { cacheReadTokens: 0, cacheWriteTokens: 0 };

  it('wraps llm calls, totals and byPurpose, deterministic ids', async () => {
    const sunk: TraceSpan[] = [];
    const t = createTracer({ traceId: 'T', pricing, sink: (s) => sunk.push(s) });
    const c = t.llm(createScriptedClient([r('claude-haiku-5-5', { inputTokens: 100, outputTokens: 10, ...z }), r('claude-sonnet-5-5', { inputTokens: 200, outputTokens: 20, cacheReadTokens: 50, cacheWriteTokens: 5 })]));
    const base = { model: 'x', system: '', messages: [], maxTokens: 1 };
    await c.complete({ ...base, purpose: 'triage' });
    await c.complete({ ...base, purpose: 'planner' });
    expect(t.spans().map((s) => [s.spanId, s.name])).toEqual([['T.1', 'llm.triage'], ['T.2', 'llm.planner']]);
    expect(sunk).toHaveLength(2);
    const tot = t.totals();
    expect(tot).toMatchObject({ llmCalls: 2, inputTokens: 300, outputTokens: 30, cacheReadTokens: 50, cacheWriteTokens: 5 });
    expect(tot.costUsd).toBeCloseTo(tot.byPurpose.triage!.costUsd + tot.byPurpose.planner!.costUsd, 12);
    expect(t.spans()[1]!.attrs).toMatchObject({ replayed: false });
  });

  it('records failed spans and rethrows', async () => {
    const t = createTracer({ traceId: 'T', pricing });
    await expect(t.span('tool.x', 'tool', async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(t.spans()[0]!.attrs).toMatchObject({ error: 'boom' });
    expect(await t.span('ok', 'op', async () => 5, { a: 1 })).toBe(5);
  });

  it('jsonlSink appends one line per span', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'tr-')), 't.jsonl');
    const t = createTracer({ traceId: 'T', pricing, sink: jsonlSink(file) });
    await t.span('a', 'op', async () => 1);
    await t.span('b', 'op', async () => 2);
    expect(readFileSync(file, 'utf8').trim().split('\n').map((l) => (JSON.parse(l) as TraceSpan).name)).toEqual(['a', 'b']);
  });
});
