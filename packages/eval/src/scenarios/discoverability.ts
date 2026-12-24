/**
 * Every record id an oracle step passes must be something an agent could have found: typed by the user, created
 * by an earlier step, or listed by a read action: a search of its entity that needs no id of that entity, or
 * inside another read action's output. A get by id finds nothing.
 */
import { z } from 'zod';
import type { ActionDef, HandlerContext, Registry } from '@askai/core';
import type { Store } from '@askai/store';
import type { Scenario } from './schema.ts';

/** Input fields, besides `id`, under which read actions take a record of each entity. */
const PARENT_KEY: Record<string, string[]> = {
  contacts: ['contactId'], companies: ['companyId'], courses: ['courseId'], communities: ['communityId'], events: ['eventId'],
  calendars: ['calendarId'], payments: ['paymentId'], forms: ['formId'], teams: ['teamId'], workflows: ['workflowId'],
};

/** All string leaves of a JSON-like value. */
function strings(v: unknown): string[] {
  if (typeof v === 'string') return [v];
  return v && typeof v === 'object' ? Object.values(v).flatMap(strings) : [];
}

function entityOf(id: string, store: Store): string | undefined {
  return store.keys().find((k) => store.c(k).get(id) !== undefined);
}

/** Can this action find records of its entity without being given the id of one? Decided from its input schema. */
function findsWithoutId(a: ActionDef<unknown, unknown, Store>): boolean {
  const { required = [] } = z.toJSONSchema(a.input, { unrepresentable: 'any', io: 'input' }) as { required?: string[] };
  const ownKeys = ['id', `${a.entity.replace(/ies$/, 'y').replace(/s$/, '')}Id`];
  return a.risk === 'read' && a.kind === 'search' && !required.some((k) => ownKeys.includes(k));
}

/**
 * Does some read action return this record? Read actions of other entities are probed with the record's own
 * references (e.g. a registration's contactId fed to a contact's activity timeline).
 */
async function listedElsewhere(id: string, entity: string, reg: Registry<Store>, ctx: HandlerContext<Store>): Promise<boolean> {
  const store = ctx.store;
  const record = store.c(entity as Parameters<Store['c']>[0]).get(id);
  const refs = strings(record).filter((v) => v !== id && entityOf(v, store) !== undefined);
  const reads: ActionDef<unknown, unknown, Store>[] = reg.actions().filter((a) => a.risk === 'read');
  for (const action of reads) {
    for (const ref of refs) {
      const refEntity = entityOf(ref, store)!;
      // `id` must name a record of the action's own entity; `contactId`, `courseId`, … name their own.
      const keys = [...(PARENT_KEY[refEntity] ?? []), ...(action.entity === refEntity ? ['id'] : [])];
      for (const key of keys) {
        // Unknown keys are stripped by Zod, so require that the action really takes this one.
        const parsed = action.input.safeParse({ [key]: ref, limit: 200 });
        if (!parsed.success || (parsed.data as Record<string, unknown>)[key] !== ref) continue;
        try {
          if (strings(await action.handler(parsed.data, ctx)).includes(id)) return true;
        } catch { /* a guard refused this probe; try the next */ }
      }
    }
  }
  return false;
}

/** Reasons why the scenario's oracle uses ids nobody could discover. `ctx.store` must be the store after the oracle run. */
export async function discoverabilityProblems(
  s: Scenario, reg: Registry<Store>, ctx: HandlerContext<Store>, seeded: Store,
): Promise<string[]> {
  const readable = new Set(reg.actions().filter(findsWithoutId).map((a) => a.entity));
  const problems = new Set<string>();
  let said = '';
  for (const turn of s.turns) {
    said += ` ${turn.user} ${turn.expect.confirm ?? ''}`;
    for (const call of turn.oracle) {
      for (const id of strings(call.args)) {
        // Records the oracle itself created are returned to the caller by the create step.
        const entity = entityOf(id, seeded);
        if (!entity || said.includes(id) || readable.has(entity)) continue;
        if (await listedElsewhere(id, entity, reg, ctx)) continue;
        problems.add(`${call.action} uses ${id}, but no read action lists ${entity} and the user never gives the id`);
      }
    }
  }
  return [...problems];
}
