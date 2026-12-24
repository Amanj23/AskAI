/** Shared helpers for modules M01-M10 (CRM core). */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import type { HandlerContext } from '@askai/core';
import { ENTITY_KEYS } from '@askai/store';
import type { EntityKey, Store } from '@askai/store';

type Ctx = HandlerContext<Store>;

export const iso = z.string().describe('ISO-8601 date-time');
export const entityRefInput = z.object({ entity: z.string(), id: z.string() });

/** Collections that are internal bookkeeping and never a user-facing "record" for tags, notes or fields. */
const NON_RECORD_COLLECTIONS = new Set<string>(['outbox', 'tagAssignments', 'customFieldValues']);

/** Throws VALIDATION unless `entity` is a real, user-facing collection name (e.g. "contacts"). */
export function assertRecordEntity(store: Store, entity: string): asserts entity is EntityKey {
  if (!store.has(entity) || NON_RECORD_COLLECTIONS.has(entity)) {
    throw new ActionError('VALIDATION', `Unknown record type "${entity}"`, { entity });
  }
}

/** Looks up an {entity,id} reference, throwing VALIDATION for unknown entity and NOT_FOUND for a missing record. */
export function requireRecord(store: Store, entity: string, id: string): Record<string, unknown> {
  assertRecordEntity(store, entity);
  return store.c(entity).require(id) as unknown as Record<string, unknown>;
}

/** The user must exist and be active (not invited or deactivated) to own records. */
export function assertActiveUser(store: Store, userId: string): void {
  const u = store.c('users').require(userId);
  if (u.status !== 'active') throw new ActionError('GUARD_FAILED', `${u.name} is ${u.status} and cannot own records`, { userId, status: u.status });
}

export function assertNotArchived(rec: { id: string }, what: string): void {
  if ((rec as { archived?: unknown }).archived === true) {
    throw new ActionError('GUARD_FAILED', `${what} ${rec.id} is archived`, { id: rec.id });
  }
}

const slugify = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
export { slugify };

export const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a 6-digit hex colour like #3b82f6');

export interface RepointResult { moved: Record<string, number>; dropped: Record<string, number> }

type Json = unknown;

function rewrite(value: Json, entity: string, loser: string, winner: string, fieldNames: string[], root: boolean): { value: Json; changed: boolean } {
  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((v) => {
      const r = rewrite(v, entity, loser, winner, fieldNames, false);
      changed ||= r.changed;
      return r.value;
    });
    return { value: changed ? out : value, changed };
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const out: Record<string, unknown> = { ...obj };
    let changed = false;
    for (const [k, v] of Object.entries(obj)) {
      if (fieldNames.includes(k) && v === loser) { out[k] = winner; changed = true; continue; }
      if (k === 'id' && !root) continue;
      if (typeof v === 'object' && v !== null) {
        const r = rewrite(v, entity, loser, winner, fieldNames, false);
        if (r.changed) { out[k] = r.value; changed = true; }
      }
    }
    // {entity, id} reference to the loser, or a {entity, recordId} assignment row.
    if (obj.entity === entity) {
      if (!root && obj.id === loser) { out.id = winner; changed = true; }
      if (obj.recordId === loser) { out.recordId = winner; changed = true; }
    }
    return { value: changed ? out : value, changed };
  }
  return { value, changed: false };
}

/**
 * Moves every reference to `loserId` over to `winnerId`, across all collections:
 *  - scalar fields named in `fieldNames` (e.g. `contactId` for contacts, `companyId` for companies),
 *  - embedded `{entity,id}` references (notes.attachedTo, tasks.relatedEntity, ...),
 *  - tag assignments and custom-field values (`{entity, recordId}`); a row that would duplicate one the winner
 *    already has is dropped instead of moved (winner's value wins).
 * Skips the loser and winner records themselves (callers handle those).
 */
export function repointReferences(
  store: Store, entity: EntityKey, loserId: string, winnerId: string, fieldNames: string[],
): RepointResult {
  const moved: Record<string, number> = {};
  const dropped: Record<string, number> = {};
  for (const key of ENTITY_KEYS) {
    if (key === 'outbox') continue;
    const col = store.c(key);
    for (const rec of col.all()) {
      if (key === entity && (rec.id === loserId || rec.id === winnerId)) continue;
      const rr = rewrite(rec, entity, loserId, winnerId, fieldNames, true);
      if (!rr.changed) continue;
      const next = rr.value as Record<string, unknown>;
      if (key === 'tagAssignments') {
        const a = next as { tagId: string; entity: string; recordId: string };
        const dup = store.c('tagAssignments').find((x) => x.id !== rec.id && x.tagId === a.tagId && x.entity === a.entity && x.recordId === a.recordId);
        if (dup.length > 0) { col.delete(rec.id); dropped[key] = (dropped[key] ?? 0) + 1; continue; }
      }
      if (key === 'customFieldValues') {
        const a = next as { fieldId: string; entity: string; recordId: string };
        const dup = store.c('customFieldValues').find((x) => x.id !== rec.id && x.fieldId === a.fieldId && x.entity === a.entity && x.recordId === a.recordId);
        if (dup.length > 0) { col.delete(rec.id); dropped[key] = (dropped[key] ?? 0) + 1; continue; }
      }
      const { id: _id, ...patch } = next;
      void _id;
      col.update(rec.id, patch as never);
      moved[key] = (moved[key] ?? 0) + 1;
    }
  }
  return { moved, dropped };
}

/** Case-insensitive string equality for uniqueness checks. */
export const sameText = (a: string | null | undefined, b: string | null | undefined): boolean =>
  a != null && b != null && a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * A pipeline stage named by id or by name (D-59). People name stages ("Proposal"), and a read shows the model only the
 * first rows of a pipeline's stage list, so a stage the user named may never reach the prompt as an id.
 */
export function findStage<S extends { id: string; name: string }>(stages: readonly S[], ref: string): S | undefined {
  return stages.find((s) => s.id === ref) ?? stages.find((s) => sameText(s.name, ref));
}

export type { Ctx };
