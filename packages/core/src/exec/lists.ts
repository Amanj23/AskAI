import { z } from 'zod';

const listKeys = new WeakMap<z.ZodType, Set<string>>();

const isList = (prop: unknown): boolean => {
  if (typeof prop !== 'object' || prop === null) return false;
  const p = prop as { type?: unknown; anyOf?: unknown };
  if (p.type === 'array' || (Array.isArray(p.type) && p.type.includes('array'))) return true;
  return Array.isArray(p.anyOf) && p.anyOf.some(isList);
};

/** Top-level input fields that the schema says are lists. Read once per schema from its JSON schema. */
function listFields(schema: z.ZodType): Set<string> {
  let keys = listKeys.get(schema);
  if (!keys) {
    const json = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as { properties?: Record<string, unknown> };
    keys = new Set(Object.entries(json.properties ?? {}).filter(([, p]) => isList(p)).map(([k]) => k));
    listKeys.set(schema, keys);
  }
  return keys;
}

/**
 * A single value given where the input wants a list becomes a one-item list: a plan that refers to one looked-up
 * record (`$s1.items[0].id`) for a filter like `contactIds` means that record. Nothing else is changed.
 */
export function wrapSingles(schema: z.ZodType, args: Record<string, unknown>): Record<string, unknown> {
  const keys = listFields(schema);
  let out: Record<string, unknown> | undefined;
  for (const k of keys) {
    const v = args[k];
    if (v === undefined || v === null || Array.isArray(v)) continue;
    out ??= { ...args };
    out[k] = [v];
  }
  return out ?? args;
}
