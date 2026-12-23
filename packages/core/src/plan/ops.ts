/** Pure operator steps of the plan DSL (DESIGN §4.1). Inputs are never mutated. */
import { ActionError, type Clock, type OpStep, type ResultHandle } from '../types.ts';
import { getPath, matchAll, matchCond } from '../filter.ts';
import { REF_RE, resolveArgs, resolveRef, toHandle, type RefEnv } from './refs.ts';

const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);
const rowsOf = (ref: string, env: RefEnv): unknown[] => asList(resolveRef(ref, env));
const keyOf = (row: unknown, by: string): unknown => getPath(row, by);

/**
 * Keys of the `in` / `with` set: objects by `by` (else `id`), primitives as themselves. Each entry is a ref or a literal
 * value, so the planner can list the values themselves ("in": ["con_1", "con_2"]).
 */
function keySet(entries: unknown, by: string, env: RefEnv): Set<unknown> {
  const values = asList(entries).flatMap((e) => (typeof e === 'string' && REF_RE.test(e) ? rowsOf(e, env) : [e]));
  return new Set(values.map((el) => (typeof el === 'object' && el !== null ? (getPath(el, by) ?? getPath(el, 'id')) : el)));
}

const compare = (a: unknown, b: unknown): number => {
  if (a === undefined || a === null) return b === undefined || b === null ? 0 : 1; // missing sorts last
  if (b === undefined || b === null) return -1;
  return a < b ? -1 : a > b ? 1 : 0;
};

/** Execute one operator step. `replan` yields an empty handle; the executor acts on it. */
export function runOp(step: OpStep, env: RefEnv, clock: Clock): ResultHandle {
  const out = (data: unknown): ResultHandle => toHandle(step.id, data);
  switch (step.op) {
    case 'filter': {
      const where = step.where.map((c) => ({ ...c, value: resolveArgs({ v: c.value }, env, clock).v }));
      return out(rowsOf(step.from, env).filter((r) => matchAll(r, where, clock)));
    }
    case 'exclude': {
      const drop = keySet(step.in, step.by, env);
      return out(rowsOf(step.from, env).filter((r) => !drop.has(keyOf(r, step.by))));
    }
    case 'intersect': {
      const keep = keySet(step.with, step.by, env);
      return out(rowsOf(step.from, env).filter((r) => keep.has(keyOf(r, step.by))));
    }
    case 'pick':
      return out(rowsOf(step.from, env).map((r) => Object.fromEntries(step.fields.map((f) => [f, getPath(r, f)]))));
    case 'dedupe': {
      const seen = new Set<unknown>();
      return out(rowsOf(step.from, env).filter((r) => {
        const k = keyOf(r, step.by);
        if (k === undefined || k === null) return true; // nothing to dedupe on
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      }));
    }
    case 'sort': {
      const sign = step.dir === 'desc' ? -1 : 1;
      return out([...rowsOf(step.from, env)].sort((a, b) => sign * compare(keyOf(a, step.by), keyOf(b, step.by))));
    }
    case 'limit':
      return out(rowsOf(step.from, env).slice(0, step.n));
    case 'group_count': {
      const counts = new Map<unknown, number>();
      for (const r of rowsOf(step.from, env)) counts.set(keyOf(r, step.by), (counts.get(keyOf(r, step.by)) ?? 0) + 1);
      return out([...counts].map(([key, count]) => ({ key, count })));
    }
    case 'assign_round_robin': {
      const to = rowsOf(step.to, env);
      if (to.length === 0) throw new ActionError('GUARD_FAILED', `Cannot assign: ${step.to} resolved to no assignees`);
      return out(rowsOf(step.items, env).map((r, i) => ({ ...(r as object), [step.as]: to[i % to.length] })));
    }
    case 'if': {
      const { subject, field, ...cond } = step.cond;
      const value = resolveRef(subject, env);
      const hit = field === ''
        ? matchCond({ v: value }, { ...cond, field: 'v' }, clock)
        : matchCond(value, { ...cond, field }, clock);
      return out({ branch: hit ? 'then' : 'else', steps: (hit ? step.then : step.else) ?? [] });
    }
    case 'replan':
      return out(undefined);
  }
}
