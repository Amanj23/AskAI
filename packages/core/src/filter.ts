/**
 * Filter evaluation shared by the DSL `filter` operator, smart lists (M09) and reports (M50).
 * One implementation, so "gt" means the same thing everywhere.
 */
import type { Clock, FilterCond } from './types.ts';
import { isSymbolicDate, resolveSymbolicDate } from './dates.ts';

/** Read a dot path with optional [n] indexes: "relatedEntity.id", "lineItems[0].qty". */
export function getPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const part of path.split('.')) {
    if (cur === null || cur === undefined) return undefined;
    const m = /^([^[\]]+)((?:\[\d+\])*)$/.exec(part);
    if (!m) return undefined;
    cur = (cur as Record<string, unknown>)[m[1]!];
    for (const idx of m[2]!.matchAll(/\[(\d+)\]/g)) {
      if (!Array.isArray(cur)) return undefined;
      cur = cur[Number(idx[1])];
    }
  }
  return cur;
}

const ISO_PREFIX = /^\d{4}-\d{2}-\d{2}/;

function comparable(v: unknown): number | string | undefined {
  if (typeof v === 'number') return v;
  if (typeof v === 'string') {
    if (ISO_PREFIX.test(v)) { const t = Date.parse(v); if (!Number.isNaN(t)) return t; }
    return v.toLowerCase();
  }
  if (typeof v === 'boolean') return v ? 1 : 0;
  return undefined;
}

function eqLoose(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  const ca = comparable(a); const cb = comparable(b);
  return ca !== undefined && ca === cb;
}

/** Evaluate one condition against a record. Symbolic dates in `value` are resolved with `clock`. */
export function matchCond(record: unknown, cond: FilterCond, clock?: Clock): boolean {
  let value = cond.value;
  if (clock && isSymbolicDate(value)) value = resolveSymbolicDate(value, clock);
  if (clock && Array.isArray(value)) value = value.map((v) => (isSymbolicDate(v) ? resolveSymbolicDate(v, clock) : v));
  const field = getPath(record, cond.field);

  switch (cond.op) {
    case 'exists': {
      const present = field !== undefined && field !== null && !(Array.isArray(field) && field.length === 0);
      return value === false ? !present : present;
    }
    case 'eq': return Array.isArray(field) ? field.some((f) => eqLoose(f, value)) : eqLoose(field, value);
    case 'neq': return Array.isArray(field) ? !field.some((f) => eqLoose(f, value)) : !eqLoose(field, value);
    case 'in': {
      const list = Array.isArray(value) ? value : [value];
      return Array.isArray(field) ? field.some((f) => list.some((v) => eqLoose(f, v))) : list.some((v) => eqLoose(field, v));
    }
    case 'nin': {
      const list = Array.isArray(value) ? value : [value];
      return Array.isArray(field) ? !field.some((f) => list.some((v) => eqLoose(f, v))) : !list.some((v) => eqLoose(field, v));
    }
    case 'contains': {
      if (Array.isArray(field)) return field.some((f) => eqLoose(f, value));
      return typeof field === 'string' && typeof value === 'string' && field.toLowerCase().includes(value.toLowerCase());
    }
    case 'gt': case 'gte': case 'lt': case 'lte': {
      if (field === null || field === undefined) return false;
      const a = comparable(field); const b = comparable(value);
      if (a === undefined || b === undefined || typeof a !== typeof b) return false;
      if (cond.op === 'gt') return a > b;
      if (cond.op === 'gte') return a >= b;
      if (cond.op === 'lt') return a < b;
      return a <= b;
    }
  }
}

/** True when a record meets every condition; shared by the filter operator, search actions and eval assertions. */
export function matchAll(record: unknown, conds: FilterCond[], clock?: Clock): boolean {
  return conds.every((c) => matchCond(record, c, clock));
}
