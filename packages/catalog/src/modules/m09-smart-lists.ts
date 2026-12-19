/**
 * M09 Smart Lists. Catalog: "Define dynamic audiences using saved filters."
 * Rules are stored as FilterCond[] and evaluated with matchAll(record, rules, clock), so symbolic dates
 * ("@today-30d") saved in a rule resolve at evaluation time, not at save time.
 */
import { z } from 'zod';
import { ActionError, matchAll } from '@askai/core';
import type { FilterCond } from '@askai/core';
import { ENTITIES } from '@askai/store';
import type { EntityKey, EntityTypes, Store } from '@askai/store';
import {
  defineModule, getAction, searchAction, createAction, patchAction, customAction, eq, contains,
} from '../factories/index.ts';
import { assertRecordEntity, sameText } from './_shared-a.ts';

type SmartList = EntityTypes['smartLists'];

const cond = z.object({
  field: z.string().min(1).max(100).describe('field path on the record, e.g. "source", "score", "address.city"'),
  op: z.enum(['eq', 'neq', 'in', 'nin', 'gt', 'gte', 'lt', 'lte', 'contains', 'exists']),
  value: z.unknown().optional().describe('literal, array for in/nin, or symbolic date like @today, @today-30d, @thisMonth.start'),
});
const rules = z.array(cond).min(1).max(20);

/** Top-level field names of an entity's schema (undefined if the schema is not a plain object). */
function fieldNames(entity: EntityKey): Set<string> | undefined {
  const shape = (ENTITIES[entity].schema as unknown as { shape?: Record<string, unknown> }).shape;
  return shape ? new Set(Object.keys(shape)) : undefined;
}

function assertRules(entity: EntityKey, conds: FilterCond[]): void {
  const known = fieldNames(entity);
  if (!known) return;
  for (const c of conds) {
    const root = c.field.split(/[.[]/)[0]!;
    if (!known.has(root)) {
      throw new ActionError('VALIDATION', `Field "${c.field}" does not exist on ${entity}`, { field: c.field, validFields: [...known] });
    }
  }
}

function assertNameFree(store: Store, entity: string, name: string, exceptId?: string): void {
  const dup = store.c('smartLists').find((s) => s.id !== exceptId && s.entity === entity && sameText(s.name, name))[0];
  if (dup) throw new ActionError('CONFLICT', `A smart list named "${dup.name}" already exists for ${entity} (${dup.id})`, { existingId: dup.id });
}

/** Records of the list's entity that match its stored rules now (archived records excluded). */
function evaluate(list: SmartList, ctx: { store: Store; clock: { now(): Date; readonly timeZone: string } }): Record<string, unknown>[] {
  if (!ctx.store.has(list.entity)) throw new ActionError('VALIDATION', `Smart list ${list.id} targets unknown record type "${list.entity}"`);
  const all = ctx.store.c(list.entity).all() as unknown as Record<string, unknown>[];
  return all.filter((r) => r.archived !== true && matchAll(r, list.filters, ctx.clock));
}

const csvCell = (v: unknown): string => {
  const s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export default defineModule({
  id: 'M09',
  key: 'smart_lists',
  name: 'Smart Lists',
  description: 'Define dynamic audiences using saved filters.',
  entity: 'smartLists',
  actions: [
    createAction({
      id: 'M09.A01', name: 'Create smart list',
      description: 'Save a named, dynamic audience: a record type (contacts, leads, opportunities, invoices ...) plus filter rules. Membership is re-evaluated whenever the list is used. Rules may use symbolic dates such as @today-30d.',
      synonyms: ['save a segment', 'build a dynamic list', 'create audience', 'save this filter as a list'],
      overlapGroup: 'create',
      useWhen: 'Saving filter rules for reuse. For a one-off lookup just use the entity\'s search action.',
      entity: 'smartLists',
      input: z.object({ name: z.string().min(1).max(100), entity: z.string().describe('collection the list is over, e.g. contacts, leads'), filters: rules }),
      validate: (input, ctx) => {
        assertRecordEntity(ctx.store, input.entity);
        assertRules(input.entity, input.filters);
        assertNameFree(ctx.store, input.entity, input.name);
      },
      build: (input) => ({ name: input.name.trim(), entity: input.entity, filters: input.filters as FilterCond[] }),
    }),

    getAction({
      id: 'M09.A02', name: 'Get smart list definition',
      description: 'Fetch a smart list\'s name, record type and saved filter rules (not its members).',
      synonyms: ['show smart list rules', 'what is in this segment definition', 'open list definition'],
      overlapGroup: 'get',
      useWhen: 'You want the rules. For the members use Preview matching records.',
      entity: 'smartLists',
    }),

    searchAction({
      id: 'M09.A03', name: 'List smart lists',
      description: 'List saved smart lists, optionally by name text or record type.',
      synonyms: ['show my segments', 'what audiences exist', 'saved lists', 'find smart list called'],
      overlapGroup: 'search',
      useWhen: 'You need a smart list id or want to see which audiences exist.',
      entity: 'smartLists',
      textFields: ['name'],
      filters: { entity: eq('entity', z.string()), nameContains: contains('name', z.string()) },
      defaultSort: (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
    }),

    patchAction({
      id: 'M09.A04', name: 'Rename smart list',
      description: 'Change a smart list\'s name. Names are unique per record type.',
      synonyms: ['change segment name', 'relabel list', 'call this list'],
      overlapGroup: 'rename',
      useWhen: 'Renaming a smart list (rules stay as they are).',
      needs: ['M09.A03'],
      entity: 'smartLists',
      input: z.object({ id: z.string(), name: z.string().min(1).max(100) }),
      guard: (s, i, ctx) => assertNameFree(ctx.store, s.entity, i.name, s.id),
      apply: (_s, i) => ({ name: i.name.trim() }),
    }),

    patchAction({
      id: 'M09.A05', name: 'Update filter rules',
      description: 'Replace the saved filter rules of a smart list with a new set (send the complete new list of rules, not a delta).',
      synonyms: ['change segment criteria', 'edit list filters', 'modify audience rules', 'redefine smart list'],
      needs: ['M09.A02'],
      entity: 'smartLists',
      input: z.object({ id: z.string(), filters: rules }),
      guard: (s, i) => assertRules(s.entity as EntityKey, i.filters as FilterCond[]),
      apply: (_s, i) => ({ filters: i.filters as FilterCond[] }),
    }),

    customAction({
      id: 'M09.A06', name: 'Preview matching records', kind: 'search', risk: 'read', entity: 'smartLists',
      description: 'Show the first matching records of a smart list as of now (symbolic dates in its rules resolved against today) plus the total match count. Archived records are excluded.',
      synonyms: ['who is in this list', 'show members of segment', 'sample of the audience', 'peek at list'],
      useWhen: 'Inspecting members. For only the number use Count matching records; for a file use Export matching records.',
      needs: ['M09.A03'],
      input: z.object({ id: z.string(), limit: z.number().int().min(1).max(100).default(10) }),
      output: z.object({ smartListId: z.string(), entity: z.string(), total: z.number(), items: z.array(z.record(z.string(), z.unknown())) }),
      handler: (input, ctx) => {
        const list = ctx.store.c('smartLists').require(input.id);
        const matches = evaluate(list, ctx);
        return { smartListId: list.id, entity: list.entity, total: matches.length, items: matches.slice(0, input.limit) };
      },
    }),

    customAction({
      id: 'M09.A07', name: 'Count matching records', kind: 'custom', risk: 'read', entity: 'smartLists',
      description: 'Count how many records currently match a smart list\'s rules (symbolic dates resolved against today).',
      synonyms: ['how many in this segment', 'size of audience', 'list size', 'number of matches'],
      useWhen: 'You only need the number.',
      needs: ['M09.A03'],
      input: z.object({ id: z.string() }),
      output: z.object({ smartListId: z.string(), entity: z.string(), count: z.number(), asOf: z.string() }),
      handler: (input, ctx) => {
        const list = ctx.store.c('smartLists').require(input.id);
        return { smartListId: list.id, entity: list.entity, count: evaluate(list, ctx).length, asOf: ctx.clock.now().toISOString() };
      },
    }),

    customAction({
      id: 'M09.A08', name: 'Export matching records', kind: 'custom', risk: 'read', entity: 'smartLists',
      description: 'Produce a CSV (or JSON) export of the records matching a smart list as of now. Simulated download: the file content is returned, nothing is sent anywhere. Capped at maxRows.',
      synonyms: ['download this segment', 'export audience to csv', 'dump list members', 'get spreadsheet of list'],
      useWhen: 'The user wants the whole list as a file. For a quick look use Preview matching records.',
      needs: ['M09.A03'],
      input: z.object({
        id: z.string(), format: z.enum(['csv', 'json']).default('csv'),
        maxRows: z.number().int().min(1).max(5000).default(1000),
      }),
      output: z.object({
        smartListId: z.string(), filename: z.string(), format: z.string(), rowCount: z.number(), totalMatches: z.number(),
        truncated: z.boolean(), columns: z.array(z.string()), content: z.string(),
      }),
      handler: (input, ctx) => {
        const list = ctx.store.c('smartLists').require(input.id);
        const matches = evaluate(list, ctx);
        const rows = matches.slice(0, input.maxRows);
        const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
        const content = input.format === 'json'
          ? JSON.stringify(rows, null, 2)
          : [columns.join(','), ...rows.map((r) => columns.map((c) => csvCell(r[c])).join(','))].join('\n');
        const stamp = ctx.clock.now().toISOString().slice(0, 10);
        const slug = list.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        return {
          smartListId: list.id, filename: `${slug}-${stamp}.${input.format}`, format: input.format, rowCount: rows.length,
          totalMatches: matches.length, truncated: matches.length > rows.length, columns, content,
        };
      },
    }),

    customAction({
      id: 'M09.A09', name: 'Duplicate smart list', kind: 'create', risk: 'write', entity: 'smartLists',
      description: 'Copy a smart list (same record type and rules) under a new name; defaults to "<name> (copy)".',
      synonyms: ['clone segment', 'copy this list', 'save list as', 'make a variant of this audience'],
      overlapGroup: 'create',
      useWhen: 'Starting a new list from an existing one. To change the original use Update filter rules.',
      needs: ['M09.A03'],
      input: z.object({ id: z.string(), name: z.string().min(1).max(100).optional() }),
      output: z.record(z.string(), z.unknown()),
      handler: (input, ctx) => {
        const src = ctx.store.c('smartLists').require(input.id);
        const name = (input.name ?? `${src.name} (copy)`).trim();
        assertNameFree(ctx.store, src.entity, name);
        const key = ctx.idempotencyKey;
        if (key !== undefined) {
          const prior = ctx.store.idempotency.get(key);
          const existing = prior ? ctx.store.c('smartLists').get(prior) : undefined;
          if (existing) return existing;
        }
        const copy = ctx.store.c('smartLists').insert({ name, entity: src.entity, filters: structuredClone(src.filters) });
        if (key !== undefined) ctx.store.idempotency.set(key, copy.id);
        return copy;
      },
    }),

    customAction({
      id: 'M09.A10', name: 'Delete smart list', kind: 'custom', risk: 'destructive', entity: 'smartLists',
      description: 'Permanently delete a smart list definition (the records it matched are not touched). Refused while a draft, scheduled, running or paused campaign still uses it as its audience.',
      synonyms: ['remove segment', 'delete audience', 'drop this list', 'get rid of smart list'],
      overlapGroup: 'delete',
      useWhen: 'Removing a saved smart list.',
      needs: ['M09.A03'],
      input: z.object({ id: z.string() }),
      output: z.object({ deleted: z.literal(true), id: z.string(), name: z.string() }),
      handler: (input, ctx) => {
        const list = ctx.store.c('smartLists').require(input.id);
        const using = ctx.store.c('campaigns').find((c) => c.smartListId === list.id && c.status !== 'completed');
        if (using.length > 0) {
          throw new ActionError('GUARD_FAILED', `Smart list is the audience of ${using.length} active campaign(s): ${using.map((c) => c.name).join(', ')}`, { campaignIds: using.map((c) => c.id) });
        }
        ctx.store.c('smartLists').delete(list.id);
        return { deleted: true as const, id: list.id, name: list.name };
      },
    }),
  ],
});
