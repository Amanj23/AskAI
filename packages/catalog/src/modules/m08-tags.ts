/**
 * M08 Tags. Catalog: "Maintain labels and apply them to records."
 * Tags are applied through `tagAssignments` rows {tagId, entity, recordId}.
 * The tag schema has no archived/mergedIntoId, so Merge tags deletes the losing tag after moving its assignments.
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import { ENTITIES } from '@askai/store';
import type { EntityTypes } from '@askai/store';
import {
  defineModule, searchAction, createAction, patchAction, customAction, contains,
} from '../factories/index.ts';
import { assertRecordEntity, hexColor, sameText } from './_shared-a.ts';

type Tag = EntityTypes['tags'];
type Assignment = EntityTypes['tagAssignments'];
const DEFAULT_COLOR = '#6366f1';

export default defineModule({
  id: 'M08',
  key: 'tags',
  name: 'Tags',
  description: 'Maintain labels and apply them to records.',
  entity: 'tags',
  actions: [
    createAction({
      id: 'M08.A01', name: 'Create tag',
      description: 'Create a label with a name and optional hex colour. Names are unique, ignoring case.',
      synonyms: ['add a tag', 'new label', 'make a tag called', 'define label'],
      overlapGroup: 'create',
      useWhen: 'Defining a new label. To put an existing tag on a record use Apply tag to record.',
      entity: 'tags',
      input: z.object({ name: z.string().min(1).max(50), color: hexColor.optional() }),
      validate: (input, ctx) => {
        const dup = ctx.store.c('tags').find((t) => sameText(t.name, input.name))[0];
        if (dup) throw new ActionError('CONFLICT', `Tag "${dup.name}" already exists (${dup.id})`, { existingId: dup.id });
      },
      build: (input) => ({ name: input.name.trim(), color: input.color ?? DEFAULT_COLOR }),
    }),

    searchAction({
      id: 'M08.A02', name: 'List tags',
      description: 'List tags, optionally filtered by name text. Use to find a tag id from a tag name.',
      synonyms: ['show all tags', 'what tags exist', 'find tag called', 'available labels'],
      overlapGroup: 'search',
      useWhen: 'You need tag ids or want to see which tags exist. For how many records use each tag use View tag usage counts.',
      entity: 'tags',
      textFields: ['name'],
      filters: { nameContains: contains('name', z.string()) },
      defaultSort: (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
    }),

    patchAction({
      id: 'M08.A03', name: 'Rename tag',
      description: 'Change a tag\'s name everywhere it is used. The new name must not clash with another tag.',
      synonyms: ['change tag name', 'relabel tag', 'call this tag'],
      overlapGroup: 'rename',
      useWhen: 'Renaming a tag. Assignments are kept.',
      needs: ['M08.A02'],
      entity: 'tags',
      input: z.object({ id: z.string(), name: z.string().min(1).max(50) }),
      guard: (t, i, ctx) => {
        const dup = ctx.store.c('tags').find((x) => x.id !== t.id && sameText(x.name, i.name))[0];
        if (dup) throw new ActionError('CONFLICT', `Tag "${dup.name}" already exists (${dup.id}); merge them instead`, { existingId: dup.id });
      },
      apply: (_t, i) => ({ name: i.name.trim() }),
    }),

    patchAction({
      id: 'M08.A04', name: 'Set tag color',
      description: 'Change the colour of a tag (6-digit hex such as #22c55e).',
      synonyms: ['change tag colour', 'recolor tag', 'make the tag red'],
      needs: ['M08.A02'],
      entity: 'tags',
      input: z.object({ id: z.string(), color: hexColor }),
      apply: (_t, i) => ({ color: i.color.toLowerCase() }),
    }),

    customAction({
      id: 'M08.A05', name: 'Delete unused tag', kind: 'custom', risk: 'destructive', entity: 'tags',
      description: 'Permanently delete a tag that is not applied to any record. Refused with the usage count if it is still in use.',
      synonyms: ['remove tag', 'delete this label', 'clean up unused tag', 'get rid of tag'],
      overlapGroup: 'delete',
      useWhen: 'Removing a tag definition that nothing uses. To take a tag off one record use Remove tag from record.',
      needs: ['M08.A10'],
      input: z.object({ id: z.string() }),
      output: z.object({ deleted: z.literal(true), id: z.string(), name: z.string() }),
      handler: (input, ctx) => {
        const tag = ctx.store.c('tags').require(input.id);
        const used = ctx.store.c('tagAssignments').count((a) => a.tagId === tag.id);
        if (used > 0) throw new ActionError('GUARD_FAILED', `Tag "${tag.name}" is applied to ${used} records; remove or merge it first`, { usage: used });
        ctx.store.c('tags').delete(tag.id);
        return { deleted: true as const, id: tag.id, name: tag.name };
      },
    }),

    customAction({
      id: 'M08.A06', name: 'Apply tag to record', kind: 'link', risk: 'write', entity: 'tagAssignments',
      description: 'Put an existing tag on one record (contact, company, lead, opportunity and so on). Refuses if the record already has the tag.',
      synonyms: ['tag this contact', 'label record', 'add tag to', 'mark with tag', 'tag him or her as', 'tag them', 'put the tag on'],
      overlapGroup: 'tag',
      useWhen: 'Adding a tag to a record. To undo use Remove tag from record.',
      needs: ['M08.A02', 'M01.A03'],
      input: z.object({ tagId: z.string(), entity: z.string().describe('collection name, e.g. contacts'), recordId: z.string() }),
      output: ENTITIES.tagAssignments.schema,
      handler: (input, ctx) => {
        const { store } = ctx;
        store.c('tags').require(input.tagId);
        assertRecordEntity(store, input.entity);
        const rec = store.c(input.entity).require(input.recordId) as unknown as { archived?: boolean };
        if (rec.archived) throw new ActionError('GUARD_FAILED', `${input.entity} ${input.recordId} is archived`);
        const key = ctx.idempotencyKey;
        const replayId = key === undefined ? undefined : store.idempotency.get(key);
        const replay = replayId === undefined ? undefined : store.c('tagAssignments').get(replayId);
        if (replay) return replay; // same request retried: return the first result
        const dup = store.c('tagAssignments').find((a) => a.tagId === input.tagId && a.entity === input.entity && a.recordId === input.recordId)[0];
        if (dup) throw new ActionError('CONFLICT', `Record already has tag ${input.tagId}`, { existingId: dup.id });
        const created = store.c('tagAssignments').insert({ tagId: input.tagId, entity: input.entity, recordId: input.recordId });
        if (key !== undefined) store.idempotency.set(key, created.id);
        return created;
      },
    }),

    customAction({
      id: 'M08.A07', name: 'Remove tag from record', kind: 'unlink', risk: 'destructive', entity: 'tagAssignments',
      description: 'Take a tag off one record. The tag itself and other records keep it.',
      synonyms: ['untag', 'remove label from', 'take tag off', 'clear tag from contact'],
      overlapGroup: 'tag',
      useWhen: 'Removing a tag from a record. To delete the tag everywhere use Delete unused tag (after removing it) or Merge tags.',
      needs: ['M08.A02'],
      input: z.object({ tagId: z.string(), entity: z.string(), recordId: z.string() }),
      output: z.object({ removed: z.literal(true), assignmentId: z.string() }),
      handler: (input, ctx) => {
        ctx.store.c('tags').require(input.tagId);
        const a = ctx.store.c('tagAssignments').find((x) => x.tagId === input.tagId && x.entity === input.entity && x.recordId === input.recordId)[0];
        if (!a) throw new ActionError('NOT_FOUND', `${input.entity} ${input.recordId} does not have tag ${input.tagId}`);
        ctx.store.c('tagAssignments').delete(a.id);
        return { removed: true as const, assignmentId: a.id };
      },
    }),

    customAction({
      id: 'M08.A08', name: 'List records with tag', kind: 'search', risk: 'read', entity: 'tagAssignments',
      description: 'List the records carrying a tag, optionally limited to one record type. Archived records are skipped unless includeArchived is set.',
      synonyms: ['who has this tag', 'contacts tagged with', 'records labelled', 'everything with tag'],
      useWhen: 'You have a tag and want its records. For contacts by tag together with other filters use Search contacts with tagIds.',
      needs: ['M08.A02'],
      input: z.object({
        tagId: z.string(), entity: z.string().optional().describe('only this collection, e.g. contacts'),
        includeArchived: z.boolean().default(false),
        limit: z.number().int().min(1).max(200).default(50), offset: z.number().int().min(0).default(0),
      }),
      output: z.object({
        tagId: z.string(), total: z.number(),
        items: z.array(z.object({ entity: z.string(), recordId: z.string(), record: z.record(z.string(), z.unknown()) })),
      }),
      handler: (input, ctx) => {
        const { store } = ctx;
        store.c('tags').require(input.tagId);
        if (input.entity) assertRecordEntity(store, input.entity);
        const rows: { entity: string; recordId: string; record: Record<string, unknown> }[] = [];
        for (const a of store.c('tagAssignments').find((x) => x.tagId === input.tagId && (!input.entity || x.entity === input.entity))) {
          if (!store.has(a.entity)) continue;
          const rec = store.c(a.entity).get(a.recordId) as unknown as Record<string, unknown> | undefined;
          if (!rec) continue;
          if (!input.includeArchived && rec.archived === true) continue;
          rows.push({ entity: a.entity, recordId: a.recordId, record: rec });
        }
        rows.sort((x, y) => x.entity.localeCompare(y.entity) || x.recordId.localeCompare(y.recordId));
        return { tagId: input.tagId, total: rows.length, items: rows.slice(input.offset, input.offset + input.limit) };
      },
    }),

    customAction({
      id: 'M08.A09', name: 'Merge tags', kind: 'custom', risk: 'destructive', entity: 'tags',
      description: 'Merge a duplicate tag into another: every record tagged with the duplicate gets the surviving tag (no double-tagging), then the duplicate tag is deleted.',
      synonyms: ['combine tags', 'consolidate duplicate labels', 'fold tag into', 'dedupe tags'],
      overlapGroup: 'merge',
      useWhen: 'Two tags mean the same thing. Contacts and companies have their own merge actions.',
      needs: ['M08.A02'],
      input: z.object({ winnerId: z.string().describe('tags id that survives'), loserId: z.string().describe('tags id merged in and deleted') }),
      output: z.object({ winner: ENTITIES.tags.schema, moved: z.number(), duplicatesDropped: z.number(), deletedTagId: z.string() }),
      handler: (input, ctx) => {
        const { store } = ctx;
        if (input.winnerId === input.loserId) throw new ActionError('VALIDATION', 'Cannot merge a tag into itself');
        const winner = store.c('tags').require(input.winnerId);
        const loser = store.c('tags').require(input.loserId);
        let moved = 0;
        let duplicatesDropped = 0;
        for (const a of store.c('tagAssignments').find((x) => x.tagId === loser.id)) {
          const has = store.c('tagAssignments').count((x) => x.tagId === winner.id && x.entity === a.entity && x.recordId === a.recordId) > 0;
          if (has) { store.c('tagAssignments').delete(a.id); duplicatesDropped += 1; } else { store.c('tagAssignments').update(a.id, { tagId: winner.id } as Partial<Assignment>); moved += 1; }
        }
        store.c('tags').delete(loser.id);
        return { winner: winner as Tag, moved, duplicatesDropped, deletedTagId: loser.id };
      },
    }),

    customAction({
      id: 'M08.A10', name: 'View tag usage counts', kind: 'custom', risk: 'read', entity: 'tagAssignments',
      description: 'Show how many records use each tag, broken down by record type, most-used first. Includes tags with zero usage, so use it to find unused tags. Pass tagId for one tag.',
      synonyms: ['how many records have each tag', 'tag statistics', 'unused tags', 'most used tags'],
      useWhen: 'You want counts per tag. To list the records themselves use List records with tag.',
      input: z.object({ tagId: z.string().optional(), unusedOnly: z.boolean().default(false), entity: z.string().optional().describe('count only this record type') }),
      output: z.object({
        items: z.array(z.object({ tagId: z.string(), name: z.string(), color: z.string(), total: z.number(), byEntity: z.record(z.string(), z.number()) })),
        total: z.number(),
      }),
      handler: (input, ctx) => {
        const { store } = ctx;
        if (input.tagId) store.c('tags').require(input.tagId);
        const counts = new Map<string, Record<string, number>>();
        for (const a of store.c('tagAssignments').all()) {
          if (input.entity && a.entity !== input.entity) continue;
          const by = counts.get(a.tagId) ?? {};
          by[a.entity] = (by[a.entity] ?? 0) + 1;
          counts.set(a.tagId, by);
        }
        const items = store.c('tags').all()
          .filter((t) => !input.tagId || t.id === input.tagId)
          .map((t) => {
            const byEntity = counts.get(t.id) ?? {};
            return { tagId: t.id, name: t.name, color: t.color, total: Object.values(byEntity).reduce((s, n) => s + n, 0), byEntity };
          })
          .filter((r) => !input.unusedOnly || r.total === 0)
          .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
        return { items, total: items.length };
      },
    }),
  ],
});
