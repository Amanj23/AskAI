/**
 * Record ids carry a fixed prefix per entity (con_, apt_, inv_ …). An action's `id` argument names a record of the
 * action's own entity (D-43), and a `<name>Id` / `<name>Ids` argument names a record of the entity called <name>s, so
 * anything else written there is a plan mistake: a contact's id passed to an appointment action, an invoice *number*
 * passed as an id, or a placeholder. The format is read from the entity card's sample row, so the core names no entity.
 */
import type { EntityName, Registry } from '../types.ts';

export function idPrefix(registry: Pick<Registry, 'entityCard'>, entity: EntityName): string | undefined {
  const id = registry.entityCard(entity)?.sample?.id;
  return typeof id === 'string' && id.includes('_') ? id.slice(0, id.indexOf('_') + 1) : undefined;
}

/** Text no record id contains: whitespace and the brackets placeholders are written in ("<the id of …>"). */
const PLACEHOLDER = /[\s<>{}[\]]/;
const ID_KEY = /^(.*[a-z])Ids?$/;
const TEMPLATE = /\{\{.*\}\}/;

/** The entity a `<name>Id` key points at, by name: "bookingPageId" → bookingPages, "authorContactId" → contacts. */
function entityForKey(key: string, entities: ReadonlySet<EntityName>): EntityName | undefined {
  const stem = ID_KEY.exec(key)?.[1];
  if (!stem) return undefined;
  const words = stem.split(/(?=[A-Z])/);
  for (let i = 0; i < words.length; i++) {
    const tail = words.slice(i).join('');
    const name = tail.charAt(0).toLowerCase() + tail.slice(1);
    const hit = [`${name}s`, `${name}es`, name.replace(/y$/, 'ies'), name].find((n) => entities.has(n));
    if (hit) return hit;
  }
  return undefined; // a role ("ownerId") or a sub-record ("stageId"): only placeholders can be told apart
}

export interface BadId { value: string; entity?: EntityName; prefix?: string }

/**
 * Literal values in the id-typed arguments of an `own`-entity action that can't be ids of the expected entity.
 * Refs and {{templates}} are resolved later, so they pass; `isBadRef` strings are reported by the validator as such.
 */
export function badIds(args: Record<string, unknown>, registry: Pick<Registry, 'actions' | 'entityCard'>, own: EntityName,
  isRef: (s: string) => boolean): BadId[] {
  const entities = new Set(registry.actions().map((a) => a.entity));
  const out: BadId[] = [];
  const check = (v: unknown, entity: EntityName | undefined): void => {
    if (Array.isArray(v)) return v.forEach((x) => check(x, entity));
    if (typeof v !== 'string' || isRef(v) || TEMPLATE.test(v)) return;
    const prefix = entity ? idPrefix(registry, entity) : undefined;
    if (!entity || !prefix) {
      if (PLACEHOLDER.test(v)) out.push({ value: v });
      return;
    }
    const sample = registry.entityCard(entity)?.sample?.id as string;
    const numbered = /^\d+$/.test(sample.slice(prefix.length));
    const ok = v.startsWith(prefix) && (numbered ? /^\d+$/.test(v.slice(prefix.length)) : !PLACEHOLDER.test(v));
    if (!ok) out.push({ value: v, entity, prefix });
  };
  const walk = (v: unknown, top: boolean): void => {
    if (Array.isArray(v)) return v.forEach((x) => walk(x, false));
    if (typeof v !== 'object' || v === null) return;
    const obj = v as Record<string, unknown>;
    for (const [k, x] of Object.entries(obj)) {
      if (k === 'id' && top) check(x, own);
      // a { entity, id } link says which entity its id belongs to; any other nested `id` may be a new sub-record's
      else if (k === 'id' && typeof obj.entity === 'string' && entities.has(obj.entity)) check(x, obj.entity);
      else if (ID_KEY.test(k)) check(x, entityForKey(k, entities));
      walk(x, false);
    }
  };
  walk(args, true);
  return out;
}

/** The message for an id that isn't one of `entity`'s ids. */
export function wrongIdMessage(stepId: string, actionId: string, value: string, entity?: string, prefix?: string): string {
  const what = entity && prefix ? `a ${entity} id (${entity} ids look like ${prefix}0001)` : 'a record id';
  return `Step ${stepId}: "${value}" is not ${what}, but ${actionId} needs one. Look the ${entity ?? 'matching'} record up first and pass its id.`;
}
