import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { percentile, summarize } from './metrics.ts';
import { targetsStatus, writeReport } from './report.ts';
import type { RequestRecord, ScenarioRun } from './run.ts';

const req = (e2eMs: number, costUsd: number, over: Partial<RequestRecord> = {}): RequestRecord => ({
  turn: 1, kind: 'message', ttfurMs: e2eMs / 2, timeToPlanMs: null, e2eMs, confirmMs: null, path: 'fast',
  llmCalls: 2, inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd, ...over,
});
const sr = (category: ScenarioRun['category'], run: number, passed: boolean, requests: RequestRecord[]): ScenarioRun =>
  ({ id: `${category}-x`, category, run, passed, failures: passed ? [] : ['turn 1: nope'], requests });

const runs = [
  sr('direct', 1, true, [req(100, 0.01)]),
  sr('direct', 2, true, [req(300, 0.01)]),
  sr('multi_step', 1, true, [req(1000, 0.05, { path: 'planner' })]),
  sr('conditional', 2, false, [req(3000, 0.09, { path: 'planner' })]),
];

describe('aggregation', () => {
  it('uses nearest-rank percentiles', () => {
    const xs = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
    expect([percentile(xs, 50), percentile(xs, 95), percentile([], 50)]).toEqual([50, 100, null]);
  });

  it('splits latency by bucket and path, and charges failed runs to successful tasks', () => {
    const s = summarize(runs);
    expect(s.overall).toMatchObject({ runs: 4, passed: 3, successRate: 0.75 });
    expect(s.repeats).toEqual({ rates: [1, 0.5], mean: 0.75, min: 0.5, max: 1 });
    expect(s.latencyByBucket.direct).toEqual({ n: 2, ttfurP50: 50, ttfurP95: 150, e2eP50: 100, e2eP95: 300 });
    expect(s.latencyByBucket.complex).toMatchObject({ n: 2, e2eP50: 1000, e2eP95: 3000 });
    expect(Object.keys(s.latencyByPath)).toEqual(['fast', 'planner']);
    expect(s.overall.perRequest.costUsd).toBeCloseTo(0.04);
    expect(s.overall.perSuccess!.costUsd).toBeCloseTo(0.16 / 3);
    expect(s.overall.perSuccess!.llmCalls).toBeCloseTo(8 / 3);
    expect(s.byCategory.direct).toMatchObject({ runs: 2, successRate: 1 });
    expect(s.byCategory.conditional!.perSuccess).toBeNull();
  });

  it('writes timestamped and latest reports, and reports missing targets', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rep-'));
    expect(targetsStatus(dir)).toBe('targets: not committed');
    const out = writeReport(dir, {
      set: 'dev', system: 'b1', runs: 2, models: { fast: 'f', strong: 's' }, llmMode: 'replay', embeddings: 'none',
      commit: 'abc', targets: targetsStatus(dir), createdAt: '2026-12-22T00:00:00.000Z',
    }, runs);
    expect(readdirSync(dir).sort()).toEqual(['dev-b1-2026-12-22T00-00-00-000Z.json', 'dev-b1-2026-12-22T00-00-00-000Z.md', 'dev-b1-latest.json', 'dev-b1-latest.md']);
    expect(out.md).toContain('3/4 scenario runs passed (75.0%)');
    expect(out.md).toContain('| complex | 2 | 500 | 1500 | 1000 | 3000 |');
    expect(out.md).toContain('turn 1: nope');
  });
});
