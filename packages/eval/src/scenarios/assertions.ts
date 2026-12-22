/** Declarative state assertions over the final store (docs/SCENARIOS.md). Shared by `eval:verify` and the eval runner. */
import { matchAll, type FilterCond } from '@askai/core';
import type { Store, EntityKey } from '@askai/store';
import type { Assertion } from './schema.ts';

export interface Baseline { hash: string; outbox: number }
export interface AssertionResult { index: number; ok: boolean; detail: string; skipped?: boolean }

function cmp(n: number, c: { eq?: number | undefined; gte?: number | undefined; lte?: number | undefined }): boolean {
  return (c.eq === undefined || n === c.eq) && (c.gte === undefined || n >= c.gte) && (c.lte === undefined || n <= c.lte);
}

export function deepMatch(actual: unknown, expected: unknown): boolean {
  if (expected && typeof expected === 'object' && !Array.isArray(expected)) {
    if (!actual || typeof actual !== 'object') return false;
    return Object.entries(expected).every(([k, v]) => deepMatch((actual as Record<string, unknown>)[k], v));
  }
  return JSON.stringify(actual) === JSON.stringify(expected);
}

export function checkAssertions(assertions: Assertion[], store: Store, base: Baseline, outcomes: string[] = []): AssertionResult[] {
  const clock = store.clock;
  return assertions.map((a, index): AssertionResult => {
    const tag = JSON.stringify(a).slice(0, 140);
    if (a.if_outcome && outcomes.length && !outcomes.includes(a.if_outcome)) return { index, ok: true, skipped: true, detail: `skipped (outcome ≠ ${a.if_outcome})` };
    if (a.unchanged) return { index, ok: store.hash() === base.hash, detail: `unchanged ${tag}` };
    if (a.outbox) {
      const d = store.outbox.count() - base.outbox;
      return { index, ok: cmp(d, a.outbox.delta), detail: `outbox delta ${d} vs ${JSON.stringify(a.outbox.delta)}` };
    }
    if (!a.collection || !store.has(a.collection)) return { index, ok: false, detail: `unknown collection ${tag}` };
    const col = store.c(a.collection as EntityKey);
    const where = (a.where ?? []) as FilterCond[];
    const matching = (): Record<string, unknown>[] =>
      (col.all() as unknown as Record<string, unknown>[]).filter((r) => matchAll(r, where, clock));

    if (a.groupBy) {
      const groups: Record<string, number> = {};
      for (const r of matching()) { const k = String(r[a.groupBy]); groups[k] = (groups[k] ?? 0) + 1; }
      const v = Object.values(groups);
      const spread = v.length ? Math.max(...v) - Math.min(...v) : 0;
      return { index, ok: v.length > 0 && spread <= (a.maxSpread ?? 0), detail: `distribution ${JSON.stringify(groups)} spread ${spread}` };
    }
    if (a.id && a.matches) {
      const r = col.get(a.id);
      return { index, ok: !!r && deepMatch(r, a.matches), detail: `record ${a.id} ${r ? '' : '(missing)'} ${tag}` };
    }
    if (a.each) {
      const recs = a.ids ? a.ids.map((id) => col.get(id) as unknown as Record<string, unknown> | undefined) : matching();
      if (recs.some((r) => !r)) return { index, ok: false, detail: `missing id ${tag}` };
      if (recs.length === 0) return { index, ok: false, detail: `each: no records (vacuous) ${tag}` };
      const bad = recs.filter((r) => !matchAll(r, a.each as FilterCond[], clock)).map((r) => r!.id);
      return { index, ok: bad.length === 0, detail: bad.length ? `each failed for ${bad.slice(0, 5).join(',')} ${tag}` : `each ok (${recs.length})` };
    }
    if (a.count) {
      const n = matching().length;
      return { index, ok: cmp(n, a.count), detail: `count ${n} vs ${JSON.stringify(a.count)} ${tag}` };
    }
    return { index, ok: false, detail: `unknown assertion ${tag}` };
  });
}
