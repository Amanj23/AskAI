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

/** Keys of a closed object schema, else null. */
function closedKeys(n: Json | undefined): Fields {
  const s = single(n);
  return s?.type === 'object' && s.additionalProperties === false && s.properties ? new Set(Object.keys(s.properties)) : null;
}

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
