/**
 * M07 Notes. Catalog: "Attach contextual notes to business records."
 * `revisions` holds the PREVIOUS versions of the body (newest last); `body` is always current.
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import { ENTITIES } from '@askai/store';
import type { EntityTypes } from '@askai/store';
import {
  defineModule, getAction, searchAction, createAction, patchAction, customAction,
  eq, gte, lte, derived,
} from '../factories/index.ts';
import { assertRecordEntity, entityRefInput, iso, requireRecord } from './_shared-a.ts';

type Note = EntityTypes['notes'];
const body = z.string().min(1).max(5000);

export default defineModule({
  id: 'M07',
  key: 'notes',
  name: 'Notes',
  description: 'Attach contextual notes to business records.',
  entity: 'notes',
  actions: [
    createAction({
      id: 'M07.A01', name: 'Create note',
      description: 'Write a note, optionally attached to a record (contact, company, lead, opportunity and so on). The author defaults to the acting user.',
      synonyms: ['add a note', 'jot down', 'log a note on', 'write a comment on the record'],
      overlapGroup: 'create',
      useWhen: 'Free-text context on a record. For something with a due date use Create task.',
      needs: ['M01.A03'],
      entity: 'notes',
      input: z.object({
        body,
        attachedTo: entityRefInput.optional().describe('the record this note is about, e.g. {entity:"contacts", id}'),
        pinned: z.boolean().default(false),
        authorId: z.string().optional().describe('users id; defaults to the acting user'),
      }),
      refs: { authorId: 'users' },
      validate: (input, ctx) => {
        if (input.attachedTo) requireRecord(ctx.store, input.attachedTo.entity, input.attachedTo.id);
        if (!input.authorId && !ctx.store.c('users').get(ctx.actor.userId)) throw new ActionError('NOT_FOUND', `Acting user ${ctx.actor.userId} not found`);
      },
      build: (input, ctx) => ({
        body: input.body, authorId: input.authorId ?? ctx.actor.userId, attachedTo: input.attachedTo ?? null,
        pinned: input.pinned, revisions: [],
      }),
    }),

    getAction({
      id: 'M07.A02', name: 'Get note',
      description: 'Fetch one note by id with its text, author, attachment and pin state.',
      synonyms: ['show note', 'open note', 'read note'],
      overlapGroup: 'get',
      useWhen: 'You already have a note id. To find notes on a record use Search notes.',
      entity: 'notes',
    }),

    searchAction({
      id: 'M07.A03', name: 'Search notes',
      description: 'Find notes by text, the record they are attached to, author, pinned state or created window.',
      synonyms: ['notes on this contact', 'find notes mentioning', 'pinned notes', 'what did we write about'],
      overlapGroup: 'search',
      useWhen: 'Looking for notes. For to-dos use Search tasks.',
      entity: 'notes',
      textFields: ['body'],
      filters: {
        attachedToId: derived(z.string().describe('id of the record the note is attached to'), (rec, v) => (rec.attachedTo as { id?: string } | null)?.id === v),
        attachedToEntity: derived(z.string().describe('collection name, e.g. contacts'), (rec, v) => (rec.attachedTo as { entity?: string } | null)?.entity === v),
        unattached: derived(z.boolean(), (rec, v) => (rec.attachedTo === null) === v),
        authorId: eq('authorId', z.string()),
        pinned: eq('pinned', z.boolean()),
        createdFrom: gte('createdAt', iso),
        createdTo: lte('createdAt', iso),
      },
      defaultSort: (a, b) => Number(b.pinned) - Number(a.pinned) || b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id),
    }),

    patchAction({
      id: 'M07.A04', name: 'Update note',
      description: 'Replace a note\'s text. The previous text is saved in its revision history.',
      synonyms: ['edit note', 'change note text', 'correct this note', 'rewrite note'],
      entity: 'notes',
      input: z.object({ id: z.string(), body }),
      guard: (n, i) => { if (n.body === i.body) throw new ActionError('VALIDATION', 'New text is identical to the current note'); },
      apply: (n, i, ctx) => ({
        body: i.body,
        revisions: [...n.revisions, { at: ctx.clock.now().toISOString(), body: n.body, authorId: ctx.actor.userId }],
      }),
    }),

    customAction({
      id: 'M07.A05', name: 'Delete note', kind: 'custom', risk: 'destructive', entity: 'notes',
      description: 'Permanently delete a note and its revision history. This cannot be undone.',
      synonyms: ['remove note', 'erase note', 'trash this note', 'discard note'],
      overlapGroup: 'delete',
      useWhen: 'Removing a note entirely. To just unlink it from a record use Detach note from record.',
      input: z.object({ id: z.string() }),
      output: z.object({ deleted: z.literal(true), id: z.string(), note: ENTITIES.notes.schema }),
      handler: (input, ctx) => {
        const note = ctx.store.c('notes').delete(input.id).before as Note;
        return { deleted: true as const, id: note.id, note };
      },
    }),

    patchAction({
      id: 'M07.A06', name: 'Attach note to record',
      description: 'Attach an unattached note to a record. A note is attached to one record at a time: detach it first to move it.',
      synonyms: ['link note to', 'file this note under', 'associate note with contact', 'pin note to record'],
      useWhen: 'Linking an existing note to a record (to label a record use Apply tag to record).',
      kind: 'link',
      entity: 'notes',
      input: z.object({ id: z.string().describe('notes id'), entity: z.string().describe('collection name, e.g. contacts'), recordId: z.string() }),
      guard: (n, i, ctx) => {
        assertRecordEntity(ctx.store, i.entity);
        ctx.store.c(i.entity).require(i.recordId);
        if (n.attachedTo?.entity === i.entity && n.attachedTo.id === i.recordId) throw new ActionError('CONFLICT', 'Note is already attached to that record');
        if (n.attachedTo) throw new ActionError('GUARD_FAILED', `Note is already attached to ${n.attachedTo.entity} ${n.attachedTo.id}; detach it first`, { attachedTo: n.attachedTo });
      },
      apply: (_n, i) => ({ attachedTo: { entity: i.entity, id: i.recordId } }),
    }),

    patchAction({
      id: 'M07.A07', name: 'Detach note from record',
      description: 'Remove a note\'s link to its record. The note itself is kept, unattached.',
      synonyms: ['unlink note', 'take note off record', 'unattach note'],
      kind: 'unlink',
      entity: 'notes',
      input: z.object({ id: z.string() }),
      guard: (n) => { if (!n.attachedTo) throw new ActionError('CONFLICT', `Note ${n.id} is not attached to any record`); },
      apply: () => ({ attachedTo: null }),
    }),

    patchAction({
      id: 'M07.A08', name: 'Pin note',
      description: 'Pin a note so it sorts to the top.',
      synonyms: ['pin this note', 'keep note at top', 'highlight note', 'star note'],
      entity: 'notes',
      input: z.object({ id: z.string() }),
      guard: (n) => { if (n.pinned) throw new ActionError('CONFLICT', `Note ${n.id} is already pinned`); },
      apply: () => ({ pinned: true }),
    }),

    patchAction({
      id: 'M07.A09', name: 'Unpin note',
      description: 'Remove the pin from a note.',
      synonyms: ['unpin this note', 'remove star', 'stop highlighting note'],
      entity: 'notes',
      input: z.object({ id: z.string() }),
      guard: (n) => { if (!n.pinned) throw new ActionError('CONFLICT', `Note ${n.id} is not pinned`); },
      apply: () => ({ pinned: false }),
    }),

    customAction({
      id: 'M07.A10', name: 'View note revision history', kind: 'custom', risk: 'read', entity: 'notes',
      description: 'Show a note\'s current text and its earlier versions, newest first, with when each was replaced.',
      synonyms: ['note history', 'previous versions of note', 'who edited this note', 'what did this note say before'],
      input: z.object({ id: z.string() }),
      output: z.object({
        noteId: z.string(), current: z.object({ body: z.string(), updatedAt: z.string() }),
        revisionCount: z.number(), revisions: z.array(z.object({ at: z.string(), body: z.string(), authorId: z.string().nullable() })),
      }),
      handler: (input, ctx) => {
        const n = ctx.store.c('notes').require(input.id);
        const revisions = [...n.revisions].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
        return { noteId: n.id, current: { body: n.body, updatedAt: n.updatedAt }, revisionCount: revisions.length, revisions };
      },
    }),
  ],
});
