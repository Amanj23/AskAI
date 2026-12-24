/** Latency and cost by stage, from synthetic trace spans. */
import { describe, expect, it } from 'vitest';
import { createTracer, loadPricing, type LlmClient, type TraceSpan } from '@askai/core';
import { summarize } from './metrics.ts';
import { markdown, type ReportMeta } from './report.ts';
import { stageSamples, type RequestRecord, type ScenarioRun } from './run.ts';

const span = (name: string, kind: TraceSpan['kind'], durationMs: number, more: Partial<TraceSpan> = {}): TraceSpan =>
  ({ traceId: 't1', spanId: name, name, kind, startMs: 0, durationMs, ...more });
const llm = (purpose: string, ms: number, costUsd: number, attrs?: Record<string, unknown>): TraceSpan =>
  span(`llm.${purpose}`, 'llm', ms, { inputTokens: 100, outputTokens: 10, cacheReadTokens: 40, cacheWriteTokens: 5, costUsd, ...(attrs ? { attrs } : {}) });

const request = (path: RequestRecord['path'], e2eMs: number, spans: TraceSpan[]): RequestRecord => ({
  turn: 1, kind: 'message', ttfurMs: e2eMs, timeToPlanMs: null, e2eMs, confirmMs: null, path, llmCalls: 1, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0,
  cacheWriteTokens: 0, costUsd: 0, stages: stageSamples(spans),
});
const run = (requests: RequestRecord[]): ScenarioRun => ({ id: 'dev-a', category: 'direct', run: 1, passed: true, failures: [], requests });
const meta: ReportMeta = { set: 'dev', system: 'b1', runs: 1, models: { fast: 'h', strong: 's' }, llmMode: 'replay', embeddings: 'none', commit: 'abc', targets: 'ok', createdAt: 't' };

describe('stageSamples', () => {
  it('keeps model calls by purpose, retrieval, preview and execution, and drops other spans', () => {
    const got = stageSamples([span('retrieve', 'retrieval', 5), llm('triage', 1, 0.5, { recordedMs: 800 }), span('preview', 'agent', 2), span('policy', 'policy', 1), span('execute', 'agent', 3)]);
    expect(got.map((s) => [s.stage, s.ms])).toEqual([['retrieval', 5], ['triage', 801], ['preview', 2], ['execution', 3]]);
    expect(got[1]!.usage).toEqual({ inputTokens: 100, outputTokens: 10, cacheReadTokens: 40, cacheWriteTokens: 5, costUsd: 0.5 });
    expect(got[0]!.usage).toBeUndefined();
  });

  it('a replayed model call carries its recorded duration on the span', async () => {
    const client: LlmClient = { complete: async () => ({ text: '', usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }, model: 'claude-haiku-5-5', durationMs: 900, replayed: true }) };
    const tr = createTracer({ traceId: 'T', pricing: loadPricing() });
    await tr.llm(client).complete({ model: 'x', system: '', messages: [], maxTokens: 1, purpose: 'summary' });
    expect(stageSamples(tr.spans())[0]!.ms).toBeGreaterThanOrEqual(900);
  });
});

describe('summary and report by stage', () => {
  const runs = [run([
    request('fast', 1000, [span('retrieve', 'retrieval', 100), llm('triage', 500, 0.001)]),
    request('planner', 3000, [span('retrieve', 'retrieval', 200), llm('triage', 700, 0.001), llm('planner', 1500, 0.02)]),
  ])];

  it('gives count, nearest-rank percentiles and share of e2e, overall and per path', () => {
    const s = summarize(runs);
    const get = (path: string, stage: string) => s.stages.find((x) => x.path === path && x.stage === stage);
    expect(get('all', 'triage')).toEqual({ path: 'all', stage: 'triage', n: 2, p50: 500, p95: 700, share: 0.3 });
    expect(get('fast', 'retrieval')).toMatchObject({ n: 1, p50: 100, share: 0.1 });
    expect(get('planner', 'planner')).toMatchObject({ n: 1, p95: 1500, share: 0.5 });
    expect(get('fast', 'planner')).toBeUndefined();
  });

  it('totals tokens and cost by purpose', () => {
    expect(summarize(runs).byPurpose.triage).toEqual({ calls: 2, inputTokens: 200, outputTokens: 20, cacheReadTokens: 80, cacheWriteTokens: 10, costUsd: 0.002 });
    expect(Object.keys(summarize(runs).byPurpose)).toEqual(['planner', 'triage']);
  });

  it('writes the sections, and leaves them out for records without stages', () => {
    const md = markdown(meta, summarize(runs), runs);
    expect(md).toContain('## Latency by stage');
    expect(md).toContain('| all | triage | 2 | 500 | 700 | 30.0% |');
    expect(md).toContain('| planner | 1 | 100 | 40 | 5 | 10 | $0.02000 |');
    const bare = [run([{ ...request('fast', 10, []), stages: [] }])];
    expect(markdown(meta, summarize(bare), bare)).not.toContain('## Latency by stage');
  });
});
