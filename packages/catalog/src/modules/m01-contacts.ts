/**
 * M01 Contacts. Catalog: "Manage people and their CRM profiles."
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import { ENTITY_KEYS } from '@askai/store';
import { ENTITIES } from '@askai/store';
import type { EntityTypes, Store } from '@askai/store';
import {
  defineModule, getAction, searchAction, createAction, patchAction, archiveAction, customAction,
  eq, gte, lte, derived,
} from '../factories/index.ts';
import { assertActiveUser, iso, repointReferences, sameText } from './_shared-a.ts';

type Contact = EntityTypes['contacts'];
const channel = z.enum(['sms', 'email', 'phone']);

/** Another live (not archived, not merged) contact already uses this email. */
function assertEmailFree(store: Store, email: string | null | undefined, selfId?: string): void {
  if (!email) return;
  const dup = store.c('contacts').find((c) => c.id !== selfId && !c.archived && sameText(c.email, email))[0];
  if (dup) throw new ActionError('CONFLICT', `Email ${email} already belongs to contact ${dup.id} (${dup.firstName} ${dup.lastName})`, { existingId: dup.id });
}

export default defineModule({
  id: 'M01',
  key: 'contacts',
  name: 'Contacts',
  description: 'Manage people and their CRM profiles.',
  entity: 'contacts',
  actions: [
    createAction({
      id: 'M01.A01', name: 'Create contact',
      description: 'Add a new person to the CRM with name and optional email, phone, company, owner and city. Refuses an email that already belongs to a live contact.',
      synonyms: ['add a contact', 'new person', 'save this customer', 'add someone to the CRM'],
      overlapGroup: 'create',
      useWhen: 'The record is a person. For a business account use Create company; for an unqualified enquiry use Create lead.',
      needs: ['M02.A03', 'M48.A03'],
      entity: 'contacts',
      input: z.object({
        firstName: z.string().min(1).max(100),
        lastName: z.string().max(100).optional(),
        email: z.email().max(200).optional(),
        phone: z.string().min(5).max(30).optional(),
        companyId: z.string().optional().describe('companies id'),
        ownerId: z.string().optional().describe('users id of the owning rep'),
        source: z.string().max(60).optional().describe('where the contact came from, e.g. referral'),
        city: z.string().max(100).optional(),
        timezone: z.string().max(60).optional().describe('IANA zone, defaults to the business zone'),
      }),
      refs: { companyId: 'companies', ownerId: 'users' },
      validate: (input, ctx) => {
        assertEmailFree(ctx.store, input.email);
        if (input.ownerId) assertActiveUser(ctx.store, input.ownerId);
        if (input.companyId && ctx.store.c('companies').require(input.companyId).archived) {
          throw new ActionError('GUARD_FAILED', `Company ${input.companyId} is archived`);
        }
      },
      build: (input, ctx) => ({
        firstName: input.firstName,
        lastName: input.lastName ?? '',
        email: input.email ?? null,
        phone: input.phone ?? null,
        companyId: input.companyId ?? null,
        ownerId: input.ownerId ?? null,
        source: input.source ?? 'manual',
        timezone: input.timezone ?? ctx.clock.timeZone,
        city: input.city ?? '',
        communicationPreferences: { sms: true, email: true, phone: true, preferredChannel: null, smsOptOutAt: null, emailUnsubscribedAt: null },
        relationships: [],
        mergedIntoId: null,
        archived: false,
      }),
    }),

    getAction({
      id: 'M01.A02', name: 'Get contact details',
      description: 'Fetch one contact by id with profile, owner, company, communication preferences and relationships.',
      synonyms: ['show contact', 'open contact', 'contact info', 'who is this person'],
      overlapGroup: 'get',
      useWhen: 'You already have a contact id. To find a contact by name or email use Search contacts first.',
      entity: 'contacts',
    }),

    searchAction({
      id: 'M01.A03', name: 'Search contacts',
      description: 'Find contacts by free text (name, email or phone), owner, company, city or tag. Archived and merged contacts are excluded unless includeArchived is set.',
      synonyms: ['find a contact', 'look up customer', 'contacts in a city', 'people with tag'],
      overlapGroup: 'search',
      useWhen: 'Looking for people. For businesses use Search companies; for unqualified enquiries use Search leads.',
      entity: 'contacts',
      textFields: ['firstName', 'lastName', 'email', 'phone'],
      nameFields: ['firstName', 'lastName'],
      filters: {
        ownerId: eq('ownerId', z.string()),
        companyId: eq('companyId', z.string()),
        cities: derived(z.array(z.string()).describe('match any city, case-insensitive'), (rec, cities) => {
          const city = String(rec.city ?? '').toLowerCase();
          return cities.some((c) => c.toLowerCase() === city);
        }),
        tagIds: derived(z.array(z.string()).describe('tags ids; matches contacts having ANY of them'), (rec, tagIds, ctx) =>
          ctx.store.c('tagAssignments').count((a) => a.entity === 'contacts' && a.recordId === rec.id && tagIds.includes(a.tagId)) > 0),
        source: eq('source', z.string()),
        createdFrom: gte('createdAt', iso),
        createdTo: lte('createdAt', iso),
      },
      defaultSort: (a, b) => `${a.firstName} ${a.lastName}`.localeCompare(`${b.firstName} ${b.lastName}`) || a.id.localeCompare(b.id),
    }),

    patchAction({
      id: 'M01.A04', name: 'Update contact details',
      description: 'Change a contact\'s name, email, phone, city, timezone or source. Owner, company and communication preferences have their own actions.',
      synonyms: ['edit contact', 'change email address', 'fix phone number', 'rename contact'],
      entity: 'contacts',
      input: z.object({
        id: z.string(),
        firstName: z.string().min(1).max(100).optional(),
        lastName: z.string().max(100).optional(),
        email: z.email().max(200).nullable().optional().describe('null clears the email'),
        phone: z.string().min(5).max(30).nullable().optional().describe('null clears the phone'),
        city: z.string().max(100).optional(),
        timezone: z.string().max(60).optional(),
        source: z.string().max(60).optional(),
      }),
      guard: (c, i, ctx) => {
        const { id: _id, ...fields } = i;
        void _id;
        if (Object.values(fields).every((v) => v === undefined)) throw new ActionError('VALIDATION', 'Provide at least one field to update');
        if (i.email) assertEmailFree(ctx.store, i.email, c.id);
      },
      apply: (_c, i) => {
        const { id: _id, ...fields } = i;
        void _id;
        return Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) as Partial<Contact>;
      },
    }),

    archiveAction({
      id: 'M01.A05', name: 'Archive contact',
      description: 'Archive a contact so it drops out of searches and lists. The record and its history are kept.',
      synonyms: ['remove contact', 'deactivate contact', 'hide this person', 'delete contact'],
      overlapGroup: 'archive',
      useWhen: 'The thing to archive is a person. Duplicates should be merged, not archived.',
      entity: 'contacts',
    }),

    customAction({
      id: 'M01.A06', name: 'Merge duplicate contacts', kind: 'custom', risk: 'destructive', entity: 'contacts',
      description: 'Merge two duplicate contacts: everything pointing at the duplicate (tags, notes, tasks, leads, opportunities, messages, invoices, custom field values and so on) moves to the surviving contact, blanks on the survivor are filled from the duplicate, and the duplicate is archived with mergedIntoId set.',
      synonyms: ['combine duplicate contacts', 'dedupe contacts', 'merge these two people', 'consolidate contact records'],
      overlapGroup: 'merge',
      useWhen: 'Two contact records are the same person. Companies and tags have their own merge actions.',
      needs: ['M01.A03'],
      input: z.object({
        winnerId: z.string().describe('contacts id that survives'),
        loserId: z.string().describe('contacts id that is merged into the winner and archived'),
      }),
      output: z.object({
        winner: ENTITIES.contacts.schema, loser: ENTITIES.contacts.schema,
        moved: z.record(z.string(), z.number()), dropped: z.record(z.string(), z.number()),
      }),
      handler: (input, ctx) => {
        const { store } = ctx;
        if (input.winnerId === input.loserId) throw new ActionError('VALIDATION', 'Cannot merge a contact into itself');
        const winner = store.c('contacts').require(input.winnerId);
        const loser = store.c('contacts').require(input.loserId);
        if (winner.archived) throw new ActionError('GUARD_FAILED', `Winner ${winner.id} is archived`);
        if (loser.archived || loser.mergedIntoId) throw new ActionError('GUARD_FAILED', `Contact ${loser.id} is already archived or merged`);

        const { moved, dropped } = repointReferences(store, 'contacts', loser.id, winner.id, ['contactId']);

        // Winner keeps its own values; only blanks are filled from the duplicate.
        const seen = new Set<string>();
        const relationships = [...winner.relationships, ...loser.relationships]
          .map((r) => (r.contactId === loser.id ? { ...r, contactId: winner.id } : r))
          .filter((r) => {
            const k = `${r.contactId}:${r.type}`;
            if (r.contactId === winner.id || seen.has(k)) return false;
            seen.add(k);
            return true;
          });
        const fill = <T,>(a: T | null, b: T | null): T | null => (a === null || a === '' ? b : a);
        const updatedWinner = store.c('contacts').update(winner.id, {
          email: fill(winner.email, loser.email),
          phone: fill(winner.phone, loser.phone),
          companyId: fill(winner.companyId, loser.companyId),
          ownerId: fill(winner.ownerId, loser.ownerId),
          city: winner.city || loser.city,
          relationships,
        }).after as Contact;
        const archivedLoser = store.c('contacts').update(loser.id, { mergedIntoId: winner.id, archived: true }).after as Contact;
        // Other contacts that listed the loser as a relationship now list the winner (handled by repointReferences via contactId).
        return { winner: updatedWinner, loser: archivedLoser, moved, dropped };
      },
    }),

    patchAction({
      id: 'M01.A07', name: 'Assign contact owner',
      description: 'Set which active user owns a contact.',
      synonyms: ['reassign contact', 'make rep the owner of contact', 'change contact owner', 'give this contact to'],
      overlapGroup: 'assign_owner',
      useWhen: 'The record is a contact. For leads, opportunities, tasks, conversations or tickets use that module\'s assign action.',
      needs: ['M48.A03', 'M49.A09'],
      kind: 'link',
      entity: 'contacts',
      input: z.object({ id: z.string().describe('contacts id'), ownerId: z.string().describe('users id') }),
      refs: { ownerId: 'users' },
      guard: (_c, i, ctx) => assertActiveUser(ctx.store, i.ownerId),
      apply: (_c, i) => ({ ownerId: i.ownerId }),
    }),

    patchAction({
      id: 'M01.A08', name: 'Set communication preferences',
      description: 'Set which channels (sms, email, phone) a contact accepts and their preferred channel. Turning a channel off records an opt-out timestamp; turning it on clears it. The preferred channel must be an enabled one.',
      synonyms: ['opt out of sms', 'unsubscribe contact from email', 'do not call', 'set preferred channel'],
      entity: 'contacts',
      input: z.object({
        id: z.string(),
        sms: z.boolean().optional(),
        email: z.boolean().optional(),
        phone: z.boolean().optional(),
        preferredChannel: channel.nullable().optional(),
      }),
      guard: (c, i) => {
        if (i.sms === undefined && i.email === undefined && i.phone === undefined && i.preferredChannel === undefined) {
          throw new ActionError('VALIDATION', 'Provide at least one preference to change');
        }
        const next = { ...c.communicationPreferences, ...(i.sms !== undefined && { sms: i.sms }), ...(i.email !== undefined && { email: i.email }), ...(i.phone !== undefined && { phone: i.phone }) };
        const pref = i.preferredChannel;
        if (pref && !next[pref]) throw new ActionError('GUARD_FAILED', `Preferred channel ${pref} is switched off for this contact`);
      },
      apply: (c, i, ctx) => {
        const p = c.communicationPreferences;
        const now = ctx.clock.now().toISOString();
        const sms = i.sms ?? p.sms;
        const email = i.email ?? p.email;
        let preferred = i.preferredChannel === undefined ? p.preferredChannel : i.preferredChannel;
        if (preferred && !(preferred === 'sms' ? sms : preferred === 'email' ? email : (i.phone ?? p.phone))) preferred = null;
        return {
          communicationPreferences: {
            sms, email, phone: i.phone ?? p.phone, preferredChannel: preferred,
            smsOptOutAt: i.sms === undefined ? p.smsOptOutAt : i.sms ? null : p.smsOptOutAt ?? now,
            emailUnsubscribedAt: i.email === undefined ? p.emailUnsubscribedAt : i.email ? null : p.emailUnsubscribedAt ?? now,
          },
        };
      },
    }),

    patchAction({
      id: 'M01.A09', name: 'Add contact relationship',
      description: 'Record that a contact is related to another contact (for example spouse, colleague, manager, referrer). One-directional: add the reverse link separately if needed.',
      synonyms: ['link two contacts', 'mark as spouse of', 'record referral relationship', 'relate contacts'],
      needs: ['M01.A03'],
      kind: 'link',
      entity: 'contacts',
      input: z.object({
        id: z.string().describe('contacts id the relationship is added to'),
        relatedContactId: z.string().describe('contacts id of the other person'),
        type: z.string().min(2).max(40).describe('e.g. spouse, colleague, manager, referrer'),
      }),
      refs: { relatedContactId: 'contacts' },
      guard: (c, i, ctx) => {
        if (i.relatedContactId === c.id) throw new ActionError('VALIDATION', 'A contact cannot be related to itself');
        if (ctx.store.c('contacts').require(i.relatedContactId).archived) throw new ActionError('GUARD_FAILED', `Contact ${i.relatedContactId} is archived`);
        const type = i.type.trim().toLowerCase();
        if (c.relationships.some((r) => r.contactId === i.relatedContactId && r.type.toLowerCase() === type)) {
          throw new ActionError('CONFLICT', `Relationship "${type}" to ${i.relatedContactId} already exists`);
        }
      },
      apply: (c, i) => ({ relationships: [...c.relationships, { contactId: i.relatedContactId, type: i.type.trim().toLowerCase() }] }),
    }),

    customAction({
      id: 'M01.A10', name: 'View contact activity timeline', kind: 'custom', risk: 'read', entity: 'contacts',
      description: 'Chronological (newest first) activity for one contact: tasks, notes, messages, conversations, leads, opportunities, appointments, invoices, payments, tickets and other records linked to them. Use to answer "what has happened with this person".',
      synonyms: ['contact history', 'what happened with this customer', 'activity feed for contact', 'interaction log'],
      useWhen: 'You need everything that touched one contact. For one message type use that module\'s search.',
      input: z.object({
        id: z.string().describe('contacts id'),
        limit: z.number().int().min(1).max(200).default(50),
        before: iso.optional().describe('only events before this instant'),
        entities: z.array(z.string()).optional().describe('restrict to these collection names, e.g. ["emailMessages","tasks"]'),
      }),
      output: z.object({
        contactId: z.string(), total: z.number(),
        items: z.array(z.object({ at: z.string(), entity: z.string(), id: z.string(), status: z.string().nullable(), summary: z.string() })),
      }),
      handler: (input, ctx) => {
        const { store } = ctx;
        const contact = store.c('contacts').require(input.id);
        const events: { at: string; entity: string; id: string; status: string | null; summary: string }[] = [];
        const textOf = (r: Record<string, unknown>): string => {
          for (const k of ['title', 'subject', 'name', 'body', 'description']) {
            if (typeof r[k] === 'string' && r[k]) return String(r[k]).slice(0, 80);
          }
          return '';
        };
        for (const key of ENTITY_KEYS) {
          if (key === 'contacts' || key === 'outbox' || key === 'tagAssignments' || key === 'customFieldValues') continue;
          if (input.entities && !input.entities.includes(key)) continue;
          for (const rec of store.c(key).all() as unknown as Record<string, unknown>[]) {
            const attendee = Array.isArray(rec.attendees) && (rec.attendees as { contactId?: string }[]).some((a) => a.contactId === contact.id);
            const attached = (rec.attachedTo as { entity?: string; id?: string } | null | undefined);
            const related = rec.contactId === contact.id || attendee || (attached?.entity === 'contacts' && attached.id === contact.id);
            if (!related) continue;
            const at = String(rec.sentAt ?? rec.startAt ?? rec.createdAt);
            const dir = typeof rec.direction === 'string' ? ` (${rec.direction})` : '';
            events.push({
              at, entity: key, id: String(rec.id), status: typeof rec.status === 'string' ? rec.status : null,
              summary: `${key}${dir}: ${textOf(rec)}`.trim(),
            });
          }
        }
        const cutoff = input.before ? Date.parse(input.before) : Infinity;
        const sorted = events
          .filter((e) => Date.parse(e.at) < cutoff)
          .sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || a.id.localeCompare(b.id));
        return { contactId: contact.id, total: sorted.length, items: sorted.slice(0, input.limit) };
      },
    }),
  ],
});
