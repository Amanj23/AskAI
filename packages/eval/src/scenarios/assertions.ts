/** Declarative state assertions over the final store (docs/SCENARIOS.md). Shared by `eval:verify` and the eval runner. */
import { matchAll, type FilterCond } from '@askai/core';
import type { Store, EntityKey } from '@askai/store';
import type { Assertion } from './schema.ts';

export interface Baseline { hash: string; outbox: number }
export interface AssertionResult { index: number; ok: boolean; detail: string; skipped?: boolean }

function cmp(n: number, c: { eq?: number | undefined; gte?: number | undefined; lte?: number | undefined }): boolean {
  return (c.eq === undefined || n === c.eq) && (c.gte === undefined || n >= c.gte) && (c.lte === undefined || n <= c.lte);
}

const ISO_DATE_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)$/;

/** JSON text with every date-time written as its instant, so two spellings of one moment are equal. */
const byInstant = (v: unknown): string | undefined => JSON.stringify(v, (_k, x: unknown) =>
  (typeof x === 'string' && ISO_DATE_TIME.test(x) && !Number.isNaN(Date.parse(x)) ? new Date(Date.parse(x)).toISOString() : x));

export function deepMatch(actual: unknown, expected: unknown): boolean {
  if (expected && typeof expected === 'object' && !Array.isArray(expected)) {
    if (!actual || typeof actual !== 'object') return false;
    return Object.entries(expected).every(([k, v]) => deepMatch((actual as Record<string, unknown>)[k], v));
  }
  return byInstant(actual) === byInstant(expected);
}

const OP: Record<string, string> = { eq: '=', ne: '≠', neq: '≠', gt: '>', gte: '≥', lt: '<', lte: '≤', in: 'in', nin: 'not in', contains: 'contains', exists: 'exists' };
const show = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v));
/** "status = open, dueAt ≥ 2026-12-28" */
const conds = (cs: readonly FilterCond[]): string => cs.map((c) => `${c.field} ${OP[c.op] ?? c.op} ${show(c.value)}`).join(', ');
/** "exactly 1", "at least 3", "between 3 and 4" */
function countWords(c: { eq?: number | undefined; gte?: number | undefined; lte?: number | undefined }): string {
  if (c.eq !== undefined) return `exactly ${c.eq}`;
  if (c.gte !== undefined && c.lte !== undefined) return `between ${c.gte} and ${c.lte}`;
  return c.gte !== undefined ? `at least ${c.gte}` : `at most ${c.lte}`;
}

/** Checks a scenario's assertions against the store after the run; each result says what was expected and what was found. */
export function checkAssertions(assertions: Assertion[], store: Store, base: Baseline, outcomes: string[] = []): AssertionResult[] {
  const clock = store.clock;
  return assertions.map((a, index): AssertionResult => {
    if (a.if_outcome && outcomes.length && !outcomes.includes(a.if_outcome)) return { index, ok: true, skipped: true, detail: `skipped (outcome ≠ ${a.if_outcome})` };
    if (a.unchanged) return { index, ok: store.hash() === base.hash, detail: 'nothing in the store should change: it changed' };
    if (a.outbox) {
      const d = store.outbox.count() - base.outbox;
      return { index, ok: cmp(d, a.outbox.delta), detail: `messages sent (outbox): expected ${countWords(a.outbox.delta)}, got ${d}` };
    }
    if (!a.collection || !store.has(a.collection)) return { index, ok: false, detail: `unknown collection ${String(a.collection)}` };
    const col = store.c(a.collection as EntityKey);
    const where = (a.where ?? []) as FilterCond[];
    const matching = (): Record<string, unknown>[] =>
      (col.all() as unknown as Record<string, unknown>[]).filter((r) => matchAll(r, where, clock));

    if (a.groupBy) {
      const groups: Record<string, number> = {};
      for (const r of matching()) { const k = String(r[a.groupBy]); groups[k] = (groups[k] ?? 0) + 1; }
      const v = Object.values(groups);
      const spread = v.length ? Math.max(...v) - Math.min(...v) : 0;
      return { index, ok: v.length > 0 && spread <= (a.maxSpread ?? 0), detail: `${a.collection}${where.length ? ` where ${conds(where)}` : ''} spread evenly by ${a.groupBy} (at most ${a.maxSpread ?? 0} apart): got ${JSON.stringify(groups)}` };
    }
    if (a.id && a.matches) {
      const r = col.get(a.id);
      const got = r ? Object.fromEntries(Object.keys(a.matches as object).map((k) => [k, (r as unknown as Record<string, unknown>)[k]])) : undefined;
      return { index, ok: !!r && deepMatch(r, a.matches), detail: `${a.collection} ${a.id} should have ${JSON.stringify(a.matches)}: ${r ? `has ${JSON.stringify(got)}` : 'missing'}` };
    }
    if (a.each) {
      const recs = a.ids ? a.ids.map((id) => col.get(id) as unknown as Record<string, unknown> | undefined) : matching();
      const scope = a.ids ? `${a.collection} ${a.ids.join(', ')}` : `${a.collection}${where.length ? ` where ${conds(where)}` : ''}`;
      if (recs.some((r) => !r)) return { index, ok: false, detail: `${scope}: some of these records don't exist` };
      if (recs.length === 0) return { index, ok: false, detail: `every ${scope} should have ${conds(a.each as FilterCond[])}: there are none` };
      const bad = recs.filter((r) => !matchAll(r, a.each as FilterCond[], clock)).map((r) => r!.id);
      return { index, ok: bad.length === 0, detail: bad.length ? `every ${scope} should have ${conds(a.each as FilterCond[])}: ${bad.length} of ${recs.length} don't (${bad.slice(0, 5).join(', ')})` : `each ok (${recs.length})` };
    }
    if (a.count) {
      const n = matching().length;
      return { index, ok: cmp(n, a.count), detail: `${a.collection}${where.length ? ` where ${conds(where)}` : ''}: expected ${countWords(a.count)}, found ${n}` };
    }
    return { index, ok: false, detail: `unknown assertion ${JSON.stringify(a).slice(0, 140)}` };
  });
}
