/**
 * Static result shapes for plan validation (D-28): which fields a step's rows carry, read from the action's
 * declared Zod output. `null` means "unknown" (open object, union, any) and switches the field check off.
 */
import { z } from 'zod';

export type Fields = ReadonlySet<string> | null;
export interface Shape {
  /** The step yields rows (a bare array, or an object with an `items` array). */
  list: boolean;
  /** Fields of each row (list) or of the record. */
  fields: Fields;
  /** For `{ items, ... }` outputs: the wrapper's own fields. */
  top: Fields;
}

export const UNKNOWN: Shape = { list: false, fields: null, top: null };

type Json = { type?: string; properties?: Record<string, Json>; additionalProperties?: unknown; items?: Json; anyOf?: Json[] };

/** Unwrap `X | null` unions to X; anything else ambiguous stays as-is. */
function single(n: Json | undefined): Json | undefined {
  if (!n?.anyOf) return n;
  const rest = n.anyOf.filter((b) => b.type !== 'null');
  return rest.length === 1 ? single(rest[0]) : n;
}

/** The row or record schema behind each field set, so later segments of a path can be checked too. */
const schemas = new WeakMap<ReadonlySet<string>, Json>();

/** Keys of a closed object schema, else null. */
function closedKeys(n: Json | undefined): Fields {
  const s = single(n);
  if (s?.type !== 'object' || s.additionalProperties !== false || !s.properties) return null;
  const keys = new Set(Object.keys(s.properties));
  schemas.set(keys, s);
  return keys;
}

/** A field name below the first one that its (closed) parent object does not declare, with the names it does. */
export function unknownNested(fields: Fields, path: string): { field: string; parent: string; valid: string[] } | null {
  const [head = '', ...rest] = path.replace(/\[[^\]]*\]/g, '.[]').split('.');
  let node = fields ? schemas.get(fields)?.properties?.[head] : undefined;
  let parent = head;
  for (const part of rest) {
    const s = single(node);
    if (s?.type === 'array' && (part === '[]' || /^\d+$/.test(part))) node = s.items;
    else {
      const keys = closedKeys(s); // null: open, a union, or not an object, so nothing can be said
      if (!keys || part === '[]' || part === '') return null;
      if (!keys.has(part)) return { field: part, parent, valid: [...keys] };
      node = s!.properties![part];
    }
    parent += part === '[]' ? '[]' : `.${part}`;
  }
  return null;
}

/** What an action's output looks like (a list or a record, and its fields), so refs can be checked before running. */
export function outputShape(schema: z.ZodType): Shape {
  const j = single(z.toJSONSchema(schema, { io: 'output', unrepresentable: 'any' }) as Json);
  if (j?.type === 'array') return { list: true, fields: closedKeys(j.items), top: null };
  const items = single(j?.properties?.items);
  if (j?.type === 'object' && items?.type === 'array') return { list: true, fields: closedKeys(items.items), top: closedKeys(j) };
  return { list: false, fields: closedKeys(j), top: null };
}

/** Fields present in `value` (or in its rows) that `shape` does not declare; empty when the shape is unknown. */
export function undeclaredFields(shape: Shape, value: unknown): string[] {
  const keys = (v: unknown): string[] => (typeof v === 'object' && v !== null && !Array.isArray(v) ? Object.keys(v) : []);
  const out = new Set<string>();
  const rows = Array.isArray(value) ? value : (value as { items?: unknown } | null)?.items;
  if (shape.list && Array.isArray(rows)) {
    if (shape.fields) for (const r of rows) for (const k of keys(r)) if (!shape.fields.has(k)) out.add(`items[].${k}`);
    if (shape.top) for (const k of keys(value)) if (!shape.top.has(k)) out.add(k);
  } else if (shape.fields) {
    for (const k of keys(value)) if (!shape.fields.has(k)) out.add(k);
  }
  return [...out];
}

/** First field name of a dotted path ("owner.name" → "owner"). */
export const headField = (path: string): string => path.split(/[.[]/)[0] ?? '';
