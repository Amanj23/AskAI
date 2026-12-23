/**
 * $ref resolution, symbolic dates and {{templates}} for the plan DSL (DESIGN §4).
 * Refs are JSONPath-lite, resolved by code; paths reuse getPath from filter.ts.
 */
import type { Clock, RecordId, ResultHandle } from '../types.ts';
import { getPath } from '../filter.ts';
import { isSymbolicDate, resolveDateString } from '../dates.ts';

export interface RefEnv {
  steps: Record<string, ResultHandle>;
  /** Current element inside forEach. */
  item?: unknown;
  /** Ids created/updated by each step of the previously executed plan. */
  last?: { created: Record<string, string[]>; updated: Record<string, string[]> };
}

/** A whole string that is a ref: "$s1", "$s1.items[*].id", "$item.x", "$last.s2.created". */
export const REF_RE = /^\$(s\d+|item|last)(?:[.[]\S*)?$/;
/** A {{template}} placeholder: "{{item.name}}", "{{s3.name}}". */
const TEMPLATE_RE = /\{\{\s*((?:s\d+|item|last)[^}]*?)\s*\}\}/g;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const PREVIEW_ROWS = 3;

/** Primitive fields only (strings cut to 120 chars). */
function flat(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (typeof v === 'string') out[k] = v.slice(0, 120);
    else if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
  }
  return out;
}

/**
 * A preview row: primitive fields, plus one level of nesting (D-40) so aggregates such as a report's per-group counts
 * are visible. A nested object keeps its primitive fields; a nested array keeps its first PREVIEW_ROWS items the same
 * way, with its length as "<key>Total" when longer. Deeper values are dropped.
 */
function trimRow(row: unknown): Record<string, unknown> {
  if (!isObj(row)) return {};
  const out = flat(row);
  for (const [k, v] of Object.entries(row)) {
    if (Array.isArray(v)) {
      const items = v.slice(0, PREVIEW_ROWS).map((x) => (isObj(x) ? flat(x) : typeof x === 'object' ? null : x)).filter((x) => x !== null);
      if (items.length) out[k] = items;
      if (v.length > PREVIEW_ROWS) out[`${k}Total`] = v.length;
    } else if (isObj(v)) {
      const f = flat(v);
      if (Object.keys(f).length) out[k] = f;
    }
  }
  return out;
}

const idOf = (row: unknown): RecordId[] => (isObj(row) && typeof row.id === 'string' ? [row.id] : []);

/** Wrap a step's raw result in a ResultHandle: count + ids + a tiny preview (CLAUDE.md rule 4). */
export function toHandle(stepId: string, data: unknown): ResultHandle {
  const rows = Array.isArray(data) ? data : isObj(data) && Array.isArray(data.items) ? data.items : undefined;
  if (rows) {
    const total = isObj(data) && typeof data.total === 'number' && data.total > rows.length ? data.total : undefined;
    return { stepId, kind: 'list', count: rows.length, ...(total === undefined ? {} : { total }), ids: rows.flatMap(idOf), preview: rows.slice(0, PREVIEW_ROWS).map(trimRow), data };
  }
  if (data === undefined || data === null) return { stepId, kind: 'none', count: 0, ids: [], preview: [], data };
  if (isObj(data)) {
    const ids = idOf(data);
    return { stepId, kind: ids.length ? 'record' : 'scalar', count: 1, ids, preview: [trimRow(data)], data };
  }
  return { stepId, kind: 'scalar', count: 1, ids: [], preview: [], data };
}

/** Project `path` over `value`, expanding every [*] and dropping null/undefined results. */
function walk(value: unknown, path: string): unknown {
  const star = path.indexOf('[*]');
  if (star === -1) return path === '' ? value : getPath(value, path);
  const before = path.slice(0, star);
  const arr = before === '' ? value : getPath(value, before);
  if (!Array.isArray(arr)) return [];
  const after = path.slice(star + 3).replace(/^\./, '');
  return arr.flatMap((el: unknown) => {
    const r = walk(el, after);
    if (after.includes('[*]')) return r as unknown[];
    return r === undefined || r === null ? [] : [r];
  });
}

/** Resolve a "$..." reference against the environment. Throws a readable Error on misuse. */
export function resolveRef(ref: string, env: RefEnv): unknown {
  const m = REF_RE.exec(ref);
  if (!m) throw new Error(`"${ref}" is not a valid reference`);
  const head = m[1]!;
  const rest = ref.slice(1 + head.length);
  const path = rest.replace(/^\./, '');

  if (head === 'item') {
    if (env.item === undefined) throw new Error(`"${ref}" uses $item outside a forEach step`);
    return walk(env.item, path);
  }
  if (head === 'last') {
    const lm = /^\.(s\d+)\.(created|updated)(?:\[(\d+)\])?$/.exec(rest);
    if (!lm) throw new Error(`"${ref}" is not valid: use $last.<stepId>.created or $last.<stepId>.updated, optionally with [N]`);
    const ids = env.last?.[lm[2] as 'created' | 'updated'][lm[1]!] ?? [];
    // out of range is a missing value, like "$s1.items[9]"
    return lm[3] === undefined ? ids : ids[Number(lm[3])];
  }
  const handle = env.steps[head];
  if (!handle) throw new Error(`"${ref}" refers to step ${head}, which has no result (unknown step, or it has not run)`);
  if (path === 'count') return handle.total ?? handle.count;
  if (path === 'ids') return handle.ids;
  // a list step is {items,...} or a bare array; "items" is implied for "$s1[*]" and "$s1[0]"
  const data = handle.kind === 'list' && Array.isArray(handle.data) ? { items: handle.data } : handle.data;
  if (path === '') return handle.kind === 'list' ? (data as { items: unknown }).items : data;
  return walk(data, rest.startsWith('[') && handle.kind === 'list' ? `items${rest}` : path);
}

const show = (v: unknown): string =>
  v === undefined || v === null ? '' : Array.isArray(v) ? v.join(', ') : typeof v === 'object' ? JSON.stringify(v) : String(v);

function resolveValue(v: unknown, env: RefEnv, clock: Clock): unknown {
  if (typeof v === 'string') {
    if (REF_RE.test(v)) return resolveRef(v, env);
    const date = resolveDateString(v, clock);
    if (isSymbolicDate(v) || date !== v) return date;
    return (v as string).replace(TEMPLATE_RE, (_: string, expr: string) => show(resolveRef(`$${expr}`, env)));
  }
  if (Array.isArray(v)) {
    // a ref written as an array element that resolves to a list means "these records": spread it, one level
    return v.flatMap((x) => {
      const r = resolveValue(x, env, clock);
      return typeof x === 'string' && REF_RE.test(x) && Array.isArray(r) ? r : [r];
    });
  }
  if (isObj(v)) {
    // a reference that resolves to nothing leaves the argument unset (D-48): "$item.ownerId" on a lead with no owner
    // means "no owner given", not "owner: null". A literal null in the plan is kept (it can mean "clear this field").
    return Object.fromEntries(Object.entries(v).flatMap(([k, x]) => {
      const r = resolveValue(x, env, clock);
      return typeof x === 'string' && REF_RE.test(x) && (r === null || r === undefined) ? [] : [[k, r]];
    }));
  }
  return v;
}

/** Deeply resolve refs, symbolic and zone-less dates, and templates in action args; other values pass through. */
export function resolveArgs(args: Record<string, unknown>, env: RefEnv, clock: Clock): Record<string, unknown> {
  return resolveValue(args, env, clock) as Record<string, unknown>;
}
