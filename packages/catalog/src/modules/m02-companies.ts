/**
 * M02 Companies. Catalog: "Manage business accounts and linked contacts."
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import { ENTITIES } from '@askai/store';
import type { EntityTypes, Store } from '@askai/store';
import {
  defineModule, getAction, searchAction, createAction, patchAction, archiveAction, customAction,
  eq, gte, lte, derived,
} from '../factories/index.ts';
import { assertActiveUser, repointReferences, sameText } from './_shared-a.ts';

type Company = EntityTypes['companies'];
type Contact = EntityTypes['contacts'];

const addressInput = z.object({
  line1: z.string().max(200), city: z.string().max(100), state: z.string().max(100),
  postalCode: z.string().max(20), country: z.string().max(100),
});

const normDomain = (d: string): string => d.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');

function assertUnique(store: Store, name: string | undefined, domain: string | null | undefined, selfId?: string): void {
  const others = store.c('companies').find((c) => c.id !== selfId && !c.archived);
  if (name) {
    const dup = others.find((c) => sameText(c.name, name));
    if (dup) throw new ActionError('CONFLICT', `A company named "${dup.name}" already exists (${dup.id})`, { existingId: dup.id });
  }
  if (domain) {
    const dup = others.find((c) => c.domain !== null && normDomain(c.domain) === domain);
    if (dup) throw new ActionError('CONFLICT', `Domain ${domain} already belongs to ${dup.name} (${dup.id})`, { existingId: dup.id });
  }
}

export default defineModule({
  id: 'M02',
  key: 'companies',
  name: 'Companies',
  description: 'Manage business accounts and linked contacts.',
  entity: 'companies',
  actions: [
    createAction({
      id: 'M02.A01', name: 'Create company',
      description: 'Add a business account with optional domain, industry, size, address and account manager. Refuses a name or domain already used by a live company.',
      synonyms: ['add an account', 'new organisation', 'register a business', 'add a company'],
      overlapGroup: 'create',
      useWhen: 'The record is a business. For a person use Create contact.',
      needs: ['M48.A03'],
      entity: 'companies',
      input: z.object({
        name: z.string().min(1).max(200),
        domain: z.string().max(200).optional().describe('website domain, e.g. acme.com'),
        industry: z.string().max(100).optional(),
        phone: z.string().min(5).max(30).optional(),
        employeeCount: z.number().int().min(0).max(10_000_000).optional(),
        address: addressInput.partial().optional(),
        accountManagerId: z.string().optional().describe('users id'),
      }),
      refs: { accountManagerId: 'users' },
      validate: (input, ctx) => {
        assertUnique(ctx.store, input.name, input.domain ? normDomain(input.domain) : undefined);
        if (input.accountManagerId) assertActiveUser(ctx.store, input.accountManagerId);
      },
      build: (input) => ({
        name: input.name.trim(),
        domain: input.domain ? normDomain(input.domain) : null,
        industry: input.industry ?? '',
        phone: input.phone ?? null,
        employeeCount: input.employeeCount ?? 0,
        address: { line1: '', city: '', state: '', postalCode: '', country: '', ...input.address },
        accountManagerId: input.accountManagerId ?? null,
        mergedIntoId: null,
        archived: false,
      }),
    }),

    getAction({
      id: 'M02.A02', name: 'Get company details',
      description: 'Fetch one company by id with industry, size, address and account manager.',
      synonyms: ['show company', 'account details', 'open company record'],
      overlapGroup: 'get',
      useWhen: 'You already have a company id. To find one by name use Search companies.',
      entity: 'companies',
    }),

    searchAction({
      id: 'M02.A03', name: 'Search companies',
      description: 'Find companies by free text (name, domain, industry), industry, account manager, city or size range. Archived and merged companies are excluded unless includeArchived is set.',
      synonyms: ['find accounts', 'look up organisation', 'companies in an industry', 'big accounts'],
      overlapGroup: 'search',
      useWhen: 'Looking for businesses. For people use Search contacts.',
      entity: 'companies',
      textFields: ['name', 'domain', 'industry'],
      filters: {
        industry: derived(z.string(), (rec, v) => String(rec.industry ?? '').toLowerCase() === v.toLowerCase()),
        accountManagerId: eq('accountManagerId', z.string()),
        city: derived(z.string(), (rec, v) => String((rec.address as { city?: string } | undefined)?.city ?? '').toLowerCase() === v.toLowerCase()),
        minEmployees: gte('employeeCount', z.number().int()),
        maxEmployees: lte('employeeCount', z.number().int()),
      },
      defaultSort: (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
    }),

    patchAction({
      id: 'M02.A04', name: 'Update company details',
      description: 'Change a company\'s name, domain, industry, phone, employee count or address (address fields are merged). The account manager has its own action.',
      synonyms: ['edit company', 'change company name', 'update account info', 'correct the address'],
      entity: 'companies',
      input: z.object({
        id: z.string(),
        name: z.string().min(1).max(200).optional(),
        domain: z.string().max(200).nullable().optional(),
        industry: z.string().max(100).optional(),
        phone: z.string().min(5).max(30).nullable().optional(),
        employeeCount: z.number().int().min(0).max(10_000_000).optional(),
        address: addressInput.partial().optional(),
      }),
      guard: (c, i, ctx) => {
        const { id: _id, ...fields } = i;
        void _id;
        if (Object.values(fields).every((v) => v === undefined)) throw new ActionError('VALIDATION', 'Provide at least one field to update');
        assertUnique(ctx.store, i.name, i.domain ? normDomain(i.domain) : undefined, c.id);
      },
      apply: (c, i) => {
        const patch: Partial<Company> = {};
        if (i.name !== undefined) patch.name = i.name.trim();
        if (i.domain !== undefined) patch.domain = i.domain === null ? null : normDomain(i.domain);
        if (i.industry !== undefined) patch.industry = i.industry;
        if (i.phone !== undefined) patch.phone = i.phone;
        if (i.employeeCount !== undefined) patch.employeeCount = i.employeeCount;
        if (i.address) patch.address = { ...c.address, ...Object.fromEntries(Object.entries(i.address).filter(([, v]) => v !== undefined)) };
        return patch;
      },
    }),

    archiveAction({
      id: 'M02.A05', name: 'Archive company',
      description: 'Archive a company so it drops out of searches. Linked contacts keep their link; the record is kept.',
      synonyms: ['remove company', 'deactivate account', 'close account record', 'delete company'],
      overlapGroup: 'archive',
      useWhen: 'The thing to archive is a company. Duplicates should be merged instead.',
      entity: 'companies',
    }),

    customAction({
      id: 'M02.A06', name: 'Link contact to company', kind: 'link', risk: 'write', entity: 'contacts',
      description: 'Make a contact belong to a company. If the contact already belongs to a different company, set replace=true to move them; otherwise the call is refused.',
      synonyms: ['add contact to company', 'attach person to account', 'associate contact with organisation', 'works at'],
      needs: ['M01.A03', 'M02.A03'],
      input: z.object({
        contactId: z.string(), companyId: z.string(),
        replace: z.boolean().default(false).describe('move the contact if already linked to another company'),
      }),
      output: z.object({ contact: ENTITIES.contacts.schema, previousCompanyId: z.string().nullable() }),
      handler: (input, ctx) => {
        const contact = ctx.store.c('contacts').require(input.contactId);
        const company = ctx.store.c('companies').require(input.companyId);
        if (contact.archived) throw new ActionError('GUARD_FAILED', `Contact ${contact.id} is archived`);
        if (company.archived) throw new ActionError('GUARD_FAILED', `Company ${company.id} is archived`);
        if (contact.companyId === company.id) throw new ActionError('CONFLICT', `${contact.firstName} ${contact.lastName} is already linked to ${company.name}`);
        if (contact.companyId && !input.replace) {
          throw new ActionError('GUARD_FAILED', `Contact ${contact.id} already belongs to ${contact.companyId}; unlink first or pass replace=true`, { companyId: contact.companyId });
        }
        const after = ctx.store.c('contacts').update(contact.id, { companyId: company.id }).after as Contact;
        return { contact: after, previousCompanyId: contact.companyId };
      },
    }),

    customAction({
      id: 'M02.A07', name: 'Unlink contact from company', kind: 'unlink', risk: 'write', entity: 'contacts',
      description: 'Remove a contact\'s company link. Optionally pass companyId to make sure the contact is linked to that specific company.',
      synonyms: ['remove contact from company', 'detach person from account', 'no longer works at', 'disassociate contact'],
      needs: ['M01.A03'],
      input: z.object({ contactId: z.string(), companyId: z.string().optional().describe('expected current company; refused if different') }),
      output: ENTITIES.contacts.schema,
      handler: (input, ctx) => {
        const contact = ctx.store.c('contacts').require(input.contactId);
        if (input.companyId) ctx.store.c('companies').require(input.companyId);
        if (!contact.companyId) throw new ActionError('CONFLICT', `Contact ${contact.id} is not linked to any company`);
        if (input.companyId && contact.companyId !== input.companyId) {
          throw new ActionError('GUARD_FAILED', `Contact ${contact.id} is linked to ${contact.companyId}, not ${input.companyId}`);
        }
        return ctx.store.c('contacts').update(contact.id, { companyId: null }).after as Contact;
      },
    }),

    patchAction({
      id: 'M02.A08', name: 'Assign account manager',
      description: 'Set which active user manages a company account.',
      synonyms: ['set account owner', 'reassign account manager', 'who manages this account', 'give company to rep'],
      overlapGroup: 'assign_owner',
      useWhen: 'The record is a company. For contacts use Assign contact owner.',
      needs: ['M48.A03', 'M49.A09'],
      kind: 'link',
      entity: 'companies',
      input: z.object({ id: z.string().describe('companies id'), accountManagerId: z.string().describe('users id') }),
      refs: { accountManagerId: 'users' },
      guard: (_c, i, ctx) => assertActiveUser(ctx.store, i.accountManagerId),
      apply: (_c, i) => ({ accountManagerId: i.accountManagerId }),
    }),

    customAction({
      id: 'M02.A09', name: 'Merge duplicate companies', kind: 'custom', risk: 'destructive', entity: 'companies',
      description: 'Merge two duplicate companies: contacts, opportunities, quotes, invoices, notes, tags and other records pointing at the duplicate move to the surviving company, blanks on the survivor are filled, and the duplicate is archived with mergedIntoId set.',
      synonyms: ['combine duplicate accounts', 'dedupe companies', 'merge these two organisations', 'consolidate company records'],
      overlapGroup: 'merge',
      useWhen: 'Two company records are the same business. Contacts and tags have their own merge actions.',
      needs: ['M02.A03'],
      input: z.object({ winnerId: z.string().describe('companies id that survives'), loserId: z.string().describe('companies id merged in and archived') }),
      output: z.object({
        winner: ENTITIES.companies.schema, loser: ENTITIES.companies.schema,
        moved: z.record(z.string(), z.number()), dropped: z.record(z.string(), z.number()),
      }),
      handler: (input, ctx) => {
        const { store } = ctx;
        if (input.winnerId === input.loserId) throw new ActionError('VALIDATION', 'Cannot merge a company into itself');
        const winner = store.c('companies').require(input.winnerId);
        const loser = store.c('companies').require(input.loserId);
        if (winner.archived) throw new ActionError('GUARD_FAILED', `Winner ${winner.id} is archived`);
        if (loser.archived || loser.mergedIntoId) throw new ActionError('GUARD_FAILED', `Company ${loser.id} is already archived or merged`);
        const { moved, dropped } = repointReferences(store, 'companies', loser.id, winner.id, ['companyId']);
        const fill = <T,>(a: T | null, b: T | null): T | null => (a === null || a === '' ? b : a);
        const updatedWinner = store.c('companies').update(winner.id, {
          domain: fill(winner.domain, loser.domain),
          phone: fill(winner.phone, loser.phone),
          accountManagerId: fill(winner.accountManagerId, loser.accountManagerId),
          industry: winner.industry || loser.industry,
          employeeCount: winner.employeeCount || loser.employeeCount,
          address: winner.address.line1 || winner.address.city ? winner.address : loser.address,
        }).after as Company;
        const archivedLoser = store.c('companies').update(loser.id, { mergedIntoId: winner.id, archived: true }).after as Company;
        return { winner: updatedWinner, loser: archivedLoser, moved, dropped };
      },
    }),

    customAction({
      id: 'M02.A10', name: 'List company contacts', kind: 'custom', risk: 'read', entity: 'contacts',
      description: 'List the contacts linked to one company (archived ones only if includeArchived is set).',
      synonyms: ['who works at this company', 'people at account', 'contacts of company', 'company staff'],
      useWhen: 'You have a company and want its people. To search contacts by other attributes use Search contacts with companyId.',
      needs: ['M02.A03'],
      input: z.object({
        companyId: z.string(), includeArchived: z.boolean().default(false),
        limit: z.number().int().min(1).max(200).default(50), offset: z.number().int().min(0).default(0),
      }),
      output: z.object({ companyId: z.string(), items: z.array(ENTITIES.contacts.schema), total: z.number() }),
      handler: (input, ctx) => {
        const company = ctx.store.c('companies').require(input.companyId);
        const all = ctx.store.c('contacts')
          .find((c) => c.companyId === company.id && (input.includeArchived || !c.archived))
          .sort((a, b) => `${a.firstName} ${a.lastName}`.localeCompare(`${b.firstName} ${b.lastName}`) || a.id.localeCompare(b.id));
        return { companyId: company.id, items: all.slice(input.offset, input.offset + input.limit), total: all.length };
      },
    }),
  ],
});
