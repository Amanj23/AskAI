/**
 * The action registry: all 50 modules, looked up by id. The agent core only sees this interface
 * (`Registry` in @askai/core) and never imports a module directly (CLAUDE.md rule 3).
 * Adding module 51 = one file in ./modules + one line below.
 */
import type { ActionDef, ActionId, EntityCard, EntityFieldCard, ModuleDef, Registry } from '@askai/core';
import { ENTITIES, createSeededStore, type Store, type EntityKey } from '@askai/store';
import type { z } from 'zod';
import { DISPLAY, refName } from './display.ts';
import m01 from './modules/m01-contacts.ts';
import m02 from './modules/m02-companies.ts';
import m03 from './modules/m03-leads.ts';
import m04 from './modules/m04-opportunities.ts';
import m05 from './modules/m05-pipelines.ts';
import m06 from './modules/m06-tasks.ts';
import m07 from './modules/m07-notes.ts';
import m08 from './modules/m08-tags.ts';
import m09 from './modules/m09-smart-lists.ts';
import m10 from './modules/m10-custom-fields.ts';
import m11 from './modules/m11-conversations.ts';
import m12 from './modules/m12-sms.ts';
import m13 from './modules/m13-email.ts';
import m14 from './modules/m14-message-templates.ts';
import m15 from './modules/m15-campaigns.ts';
import m16 from './modules/m16-workflows.ts';
import m17 from './modules/m17-event-triggers.ts';
import m18 from './modules/m18-forms.ts';
import m19 from './modules/m19-surveys.ts';
import m20 from './modules/m20-calendars.ts';
import m21 from './modules/m21-appointments.ts';
import m22 from './modules/m22-availability.ts';
import m23 from './modules/m23-booking-pages.ts';
import m24 from './modules/m24-events.ts';
import m25 from './modules/m25-products.ts';
import m26 from './modules/m26-prices.ts';
import m27 from './modules/m27-quotes.ts';
import m28 from './modules/m28-invoices.ts';
import m29 from './modules/m29-payments.ts';
import m30 from './modules/m30-subscriptions.ts';
import m31 from './modules/m31-coupons.ts';
import m32 from './modules/m32-orders.ts';
import m33 from './modules/m33-refunds.ts';
import m34 from './modules/m34-tax-rules.ts';
import m35 from './modules/m35-websites.ts';
import m36 from './modules/m36-funnels.ts';
import m37 from './modules/m37-landing-pages.ts';
import m38 from './modules/m38-blogs.ts';
import m39 from './modules/m39-media-assets.ts';
import m40 from './modules/m40-courses.ts';
import m41 from './modules/m41-lessons.ts';
import m42 from './modules/m42-enrollments.ts';
import m43 from './modules/m43-communities.ts';
import m44 from './modules/m44-memberships.ts';
import m45 from './modules/m45-reviews.ts';
import m46 from './modules/m46-listings.ts';
import m47 from './modules/m47-tickets.ts';
import m48 from './modules/m48-users.ts';
import m49 from './modules/m49-teams.ts';
import m50 from './modules/m50-reports.ts';

export const MODULES: ModuleDef<Store>[] = [m01, m02, m03, m04, m05, m06, m07, m08, m09, m10, m11, m12, m13, m14, m15, m16, m17, m18, m19, m20, m21, m22, m23, m24, m25, m26, m27, m28, m29, m30, m31, m32, m33, m34, m35, m36, m37, m38, m39, m40, m41, m42, m43, m44, m45, m46, m47, m48, m49, m50];

/* ---------------- entity cards (planner sees real field names: DESIGN 4.1) ---------------- */

type AnyZod = z.ZodType & { _zod: { def: Record<string, unknown> & { type: string } } };

function unwrap(s: AnyZod): AnyZod {
  let cur = s;
  for (let i = 0; i < 10; i++) {
    const def = cur._zod.def;
    if (def.type === 'optional' || def.type === 'nullable' || def.type === 'default' || def.type === 'readonly') cur = def.innerType as AnyZod;
    else if (def.type === 'pipe') cur = def.in as AnyZod;
    else break;
  }
  return cur;
}

function fieldCard(name: string, schema: AnyZod): EntityFieldCard {
  const s = unwrap(schema);
  const def = s._zod.def;
  const isId = /(^id$|Id$)/.test(name);
  const isIdList = /Ids$/.test(name);
  switch (def.type) {
    case 'enum': return { name, type: 'enum', enumValues: Object.values(def.entries as Record<string, string>) };
    case 'number': return { name, type: 'number' };
    case 'boolean': return { name, type: 'boolean' };
    case 'array': {
      const el = unwrap(def.element as AnyZod)._zod.def.type;
      return { name, type: isIdList ? 'id[]' : el === 'string' ? 'string[]' : 'object' };
    }
    case 'object': return { name, type: 'object' };
    case 'string': {
      if (isId) return { name, type: 'id' };
      if (/At$|Date$|^date$|^start|^end/.test(name)) return { name, type: 'datetime' };
      return { name, type: 'string' };
    }
    default: return { name, type: 'string' };
  }
}

let sampleStore: Store | undefined;
const cardCache = new Map<string, EntityCard>();

/** Compact schema + one real sample row for an entity. Samples come from the deterministic seed. */
export function buildEntityCard(entity: string): EntityCard | undefined {
  if (cardCache.has(entity)) return cardCache.get(entity);
  const def = (ENTITIES as Record<string, { schema: z.ZodType }>)[entity];
  if (!def) return undefined;
  const shape = (def.schema as unknown as { shape: Record<string, AnyZod> }).shape;
  const fields = Object.entries(shape).map(([k, v]) => fieldCard(k, v));
  sampleStore ??= createSeededStore();
  const row = sampleStore.c(entity as EntityKey).all()[0] as Record<string, unknown> | undefined;
  const sample: Record<string, unknown> = {};
  if (row) for (const [k, v] of Object.entries(row)) {
    // keep the sample compact: scalars and short arrays only
    if (Array.isArray(v)) sample[k] = v.slice(0, 2);
    else if (v && typeof v === 'object') sample[k] = JSON.stringify(v).length > 120 ? '{…}' : v;
    else sample[k] = typeof v === 'string' && v.length > 80 ? v.slice(0, 77) + '…' : v;
  }
  // amounts in minor units, so they are never shown as if they were whole currency units
  const moneyFields = fields.filter((f) => f.type === 'number' && /Minor$|^(subtotal|total|amountPaid)$/.test(f.name)).map((f) => f.name);
  const card: EntityCard = { entity, fields, sample, display: DISPLAY[entity as EntityKey], moneyFields };
  cardCache.set(entity, card);
  return card;
}

/* ---------------- registry ---------------- */

export function createRegistry(modules: ModuleDef<Store>[] = MODULES): Registry<Store> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- heterogeneous action I/O
  const byId = new Map<ActionId, ActionDef<any, any, Store>>();
  for (const m of modules) for (const a of m.actions) {
    if (byId.has(a.id)) throw new Error(`Duplicate action id ${a.id}`);
    byId.set(a.id, a);
  }
  return {
    modules: () => modules,
    action: (id) => byId.get(id),
    actions: () => [...byId.values()],
    entityCard: (entity) => buildEntityCard(entity),
    refLabel: (field, id, ctx) => refName(ctx.store, field, id),
  };
}
