import { appendFileSync } from 'node:fs';
import type { LlmClient, TraceSpan } from '../types.ts';
import { costUsd, type Pricing } from './cost.ts';

export interface TraceTotals {
  llmCalls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  byPurpose: Record<string, { calls: number; costUsd: number }>;
}

export interface Tracer {
  span<T>(name: string, kind: TraceSpan['kind'], fn: () => Promise<T>, attrs?: Record<string, unknown>): Promise<T>;
  llm(client: LlmClient): LlmClient;
  spans(): TraceSpan[];
  totals(): TraceTotals;
}

export const jsonlSink = (file: string) => (s: TraceSpan): void => appendFileSync(file, JSON.stringify(s) + '\n');

/** Records spans (model calls, retrieval, steps) with their timing, tokens and cost for one turn. */
export function createTracer(opts: { traceId: string; sink?: (s: TraceSpan) => void; pricing: Pricing }): Tracer {
  const all: TraceSpan[] = [];
  let n = 0;
  const emit = (s: TraceSpan): void => {
    all.push(s);
    try { opts.sink?.(s); } catch { /* tracing must never fail a turn */ }
  };
  const base = (name: string, kind: TraceSpan['kind']) => ({
    traceId: opts.traceId,
    spanId: `${opts.traceId}.${++n}`,
    name,
    kind,
    startMs: Date.now(),
    t0: performance.now(),
  });

  async function span<T>(name: string, kind: TraceSpan['kind'], fn: () => Promise<T>, attrs?: Record<string, unknown>): Promise<T> {
    const { t0, ...head } = base(name, kind);
    try {
      const out = await fn();
      emit({ ...head, durationMs: performance.now() - t0, ...(attrs && { attrs }) });
      return out;
    } catch (e) {
      emit({ ...head, durationMs: performance.now() - t0, attrs: { ...attrs, error: e instanceof Error ? e.message : String(e) } });
      throw e;
    }
  }

  return {
    span,
    llm: (client) => ({
      async complete(req) {
        const { t0, ...head } = base(`llm.${req.purpose}`, 'llm');
        try {
          const r = await client.complete(req);
          emit({
            ...head,
            durationMs: performance.now() - t0,
            model: r.model,
            inputTokens: r.usage.inputTokens,
            outputTokens: r.usage.outputTokens,
            cacheReadTokens: r.usage.cacheReadTokens,
            cacheWriteTokens: r.usage.cacheWriteTokens,
            costUsd: costUsd(r.model, r.usage, opts.pricing),
            // a replayed call takes no time here, so keep what it took when recorded
            attrs: { firstTokenMs: r.firstTokenMs, replayed: r.replayed ?? false, ...(r.replayed ? { recordedMs: r.durationMs } : {}) },
          });
          return r;
        } catch (e) {
          emit({ ...head, durationMs: performance.now() - t0, model: req.model, attrs: { error: e instanceof Error ? e.message : String(e) } });
          throw e;
        }
      },
    }),
    spans: () => [...all],
    totals() {
      const t: TraceTotals = { llmCalls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, byPurpose: {} };
      for (const s of all) {
        if (s.kind !== 'llm' || s.costUsd === undefined) continue;
        t.llmCalls++;
        t.inputTokens += s.inputTokens ?? 0;
        t.outputTokens += s.outputTokens ?? 0;
        t.cacheReadTokens += s.cacheReadTokens ?? 0;
        t.cacheWriteTokens += s.cacheWriteTokens ?? 0;
        t.costUsd += s.costUsd;
        const p = (t.byPurpose[s.name.slice(4)] ??= { calls: 0, costUsd: 0 });
        p.calls++;
        p.costUsd += s.costUsd;
      }
      return t;
    },
  };
}
