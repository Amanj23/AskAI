/**
 * Record ids carry a fixed prefix per entity (con_, apt_, inv_ …). An action's `id` argument names a record of the
 * action's own entity (D-43), so an id with another prefix is a plan mistake: a contact's id passed to an
 * appointment action, or an invoice *number* passed as an id. The prefix is read from the entity card's sample row,
 * so the core names no entity.
 */
import type { EntityName, Registry } from '../types.ts';

export function idPrefix(registry: Pick<Registry, 'entityCard'>, entity: EntityName): string | undefined {
  const id = registry.entityCard(entity)?.sample?.id;
  return typeof id === 'string' && id.includes('_') ? id.slice(0, id.indexOf('_') + 1) : undefined;
}

/** The message for an id that isn't one of `entity`'s ids. */
export function wrongIdMessage(stepId: string, actionId: string, value: string, entity: string, prefix: string): string {
  return `Step ${stepId}: "${value}" is not a ${entity} id (${entity} ids look like ${prefix}0001), but ${actionId} needs one. Look the ${entity} record up first and pass its id.`;
}
