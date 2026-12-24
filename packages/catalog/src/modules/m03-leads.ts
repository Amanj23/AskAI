/**
 * M03 Leads. Catalog: "Capture, qualify, and route prospective customers."
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import { ENTITIES } from '@askai/store';
import type { EntityTypes, Store } from '@askai/store';
import {
  tieredSearch, entityWords,
  defineModule, getAction, createAction, patchAction, transitionAction, customAction,
} from '../factories/index.ts';
import { assertActiveUser, findStage, iso } from './_shared-a.ts';

type Lead = EntityTypes['leads'];
const source = z.enum(['facebook_ads', 'google_ads', 'website_form', 'referral', 'organic', 'event', 'cold_outreach', 'partner']);
const status = z.enum(['new', 'contacted', 'qualified', 'disqualified', 'converted']);
const OPEN_STATUSES: Lead['status'][] = ['new', 'contacted', 'qualified'];

function assertOpen(lead: Lead): void {
  if (!OPEN_STATUSES.includes(lead.status)) {
    throw new ActionError('GUARD_FAILED', `Lead ${lead.id} is ${lead.status} and can no longer be edited`, { status: lead.status });
  }
}

/** Latest inbound message time per contact (SMS or email message, or conversation lastInboundAt). */
function latestInboundByContact(store: Store): Map<string, string> {
  const latest = new Map<string, string>();
  const bump = (contactId: string, at: string | null): void => {
    if (!at) return;
    const cur = latest.get(contactId);
    if (cur === undefined || Date.parse(at) > Date.parse(cur)) latest.set(contactId, at);
  };
  for (const m of store.c('smsMessages').all()) if (m.direction === 'inbound') bump(m.contactId, m.sentAt ?? m.createdAt);
  for (const m of store.c('emailMessages').all()) if (m.direction === 'inbound') bump(m.contactId, m.sentAt ?? m.createdAt);
  for (const c of store.c('conversations').all()) bump(c.contactId, c.lastInboundAt);
  return latest;
}

export default defineModule({
  id: 'M03',
  key: 'leads',
  name: 'Leads',
  description: 'Capture, qualify, and route prospective customers.',
  entity: 'leads',
  actions: [
    createAction({
      id: 'M03.A01', name: 'Create lead',
      description: 'Capture a prospective customer as a lead for an existing contact, with its source and optional campaign, owner and score. Refuses a second open lead for the same contact and source.',
      synonyms: ['add a lead', 'log an enquiry', 'new prospect', 'capture lead'],
      overlapGroup: 'create',
      useWhen: 'Someone showed interest but is not yet a deal. The contact must exist (Create contact first). For a qualified deal use Create opportunity.',
      needs: ['M01.A03', 'M48.A03'],
      entity: 'leads',
      input: z.object({
        contactId: z.string().describe('contacts id'),
        source,
        campaignId: z.string().optional().describe('campaigns id'),
        ownerId: z.string().optional().describe('users id'),
        score: z.number().int().min(0).max(100).optional(),
        qualificationAnswers: z.record(z.string().max(60), z.string().max(500)).optional(),
      }),
      refs: { contactId: 'contacts', campaignId: 'campaigns', ownerId: 'users' },
      validate: (input, ctx) => {
        const contact = ctx.store.c('contacts').require(input.contactId);
        if (contact.archived) throw new ActionError('GUARD_FAILED', `Contact ${contact.id} is archived`);
        if (input.ownerId) assertActiveUser(ctx.store, input.ownerId);
        const dup = ctx.store.c('leads').find((l) => l.contactId === input.contactId && l.source === input.source && OPEN_STATUSES.includes(l.status))[0];
        if (dup) throw new ActionError('CONFLICT', `Contact already has an open ${input.source} lead (${dup.id})`, { existingId: dup.id });
      },
      build: (input) => ({
        contactId: input.contactId,
        source: input.source,
        campaignId: input.campaignId ?? null,
        status: 'new' as const,
        score: input.score ?? 0,
        ownerId: input.ownerId ?? null,
        qualificationAnswers: input.qualificationAnswers ?? {},
        disqualifiedReason: null,
        convertedOpportunityId: null,
      }),
    }),

    getAction({
      id: 'M03.A02', name: 'Get lead details',
      description: 'Fetch one lead by id with source, status, score, owner and qualification answers.',
      synonyms: ['show lead', 'open lead', 'lead info'],
      overlapGroup: 'get',
      useWhen: 'You already have a lead id. To find leads by filters use Search leads.',
      entity: 'leads',
    }),

    customAction({
      id: 'M03.A03', name: 'Search leads', kind: 'search', risk: 'read', entity: 'leads',
      description: 'Find leads by created date range, source, status, owner, campaign, minimum score, free text (contact name or email) and whether they replied. "replied" = the lead\'s contact has an inbound SMS or email (or a conversation with lastInboundAt) AFTER the lead was created. Each item is the lead plus contactName, contactEmail and lastInboundAt (latest inbound message ever, or null).',
      synonyms: ['list leads', 'which leads replied', 'leads from facebook', 'new leads last week', 'leads who have not responded'],
      overlapGroup: 'search',
      useWhen: 'Looking for prospects, especially "who replied / did not reply". For people in general use Search contacts; for deals use Search opportunities.',
      needs: ['M48.A03'],
      input: z.object({
        query: z.string().optional().describe('matches contact name or email'),
        createdFrom: iso.optional(),
        createdTo: iso.optional(),
        sources: z.array(source).optional(),
        statuses: z.array(status).optional(),
        ownerIds: z.array(z.string()).optional(),
        campaignId: z.string().optional(),
        minScore: z.number().int().min(0).max(100).optional(),
        replied: z.boolean().optional().describe('true: contact sent an inbound message after the lead was created; false: they did not'),
        limit: z.number().int().min(1).max(200).default(25),
        offset: z.number().int().min(0).default(0),
      }),
      output: z.object({ items: z.array(ENTITIES.leads.schema.extend({
        contactName: z.string(), contactEmail: z.string().nullable(), lastInboundAt: z.string().nullable(),
      })), total: z.number() }),
      handler: (input, ctx) => {
        const { store } = ctx;
        const inbound = latestInboundByContact(store);
        const q = input.query?.trim().toLowerCase();
        const from = input.createdFrom ? Date.parse(input.createdFrom) : undefined;
        const to = input.createdTo ? Date.parse(input.createdTo) : undefined;
        const rows = [];
        for (const lead of store.c('leads').all()) {
          const created = Date.parse(lead.createdAt);
          if (from !== undefined && created < from) continue;
          if (to !== undefined && created > to) continue;
          if (input.sources && !input.sources.includes(lead.source)) continue;
          if (input.statuses && !input.statuses.includes(lead.status)) continue;
          if (input.ownerIds && !(lead.ownerId !== null && input.ownerIds.includes(lead.ownerId))) continue;
          if (input.campaignId !== undefined && lead.campaignId !== input.campaignId) continue;
          if (input.minScore !== undefined && lead.score < input.minScore) continue;
          const contact = store.c('contacts').get(lead.contactId);
          const contactName = contact ? `${contact.firstName} ${contact.lastName}`.trim() : '';
          const contactEmail = contact?.email ?? null;
          const lastInboundAt = inbound.get(lead.contactId) ?? null;
          const replied = lastInboundAt !== null && Date.parse(lastInboundAt) > created;
          if (input.replied !== undefined && replied !== input.replied) continue;
          rows.push({ ...lead, contactName, contactEmail, lastInboundAt });
        }
        const found = q
          ? tieredSearch(rows, q, { name: (r) => r.contactName, text: (r) => `${r.contactName} ${r.contactEmail ?? ''}` }, entityWords('leads'))
          : rows;
        found.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
        return { items: found.slice(input.offset, input.offset + input.limit), total: found.length };
      },
    }),

    patchAction({
      id: 'M03.A04', name: 'Update lead details',
      description: 'Change an open lead\'s pipeline status (new, contacted, qualified) or its campaign. Disqualifying and converting have their own actions; closed leads cannot be edited.',
      synonyms: ['edit lead', 'mark lead contacted', 'mark lead qualified', 'change lead campaign'],
      entity: 'leads',
      input: z.object({
        id: z.string(),
        status: z.enum(['new', 'contacted', 'qualified']).optional(),
        campaignId: z.string().nullable().optional().describe('campaigns id; null clears'),
      }),
      refs: { campaignId: 'campaigns' },
      guard: (l, i) => {
        if (i.status === undefined && i.campaignId === undefined) throw new ActionError('VALIDATION', 'Provide status or campaignId');
        assertOpen(l);
      },
      apply: (_l, i) => ({
        ...(i.status !== undefined ? { status: i.status } : {}),
        ...(i.campaignId !== undefined ? { campaignId: i.campaignId } : {}),
      }),
    }),

    customAction({
      id: 'M03.A05', name: 'Assign lead owner', kind: 'link', risk: 'write', entity: 'leads',
      description: 'Set which user owns a lead. The owner must be an active user.',
      synonyms: ['reassign lead', 'route lead to rep', 'give this lead to', 'change lead owner'],
      overlapGroup: 'assign_owner',
      useWhen: 'The record is a lead. For contacts, opportunities, tasks or tickets use that module\'s assign action.',
      needs: ['M03.A03', 'M48.A03', 'M49.A09'],
      input: z.object({ leadId: z.string(), ownerId: z.string() }),
      output: ENTITIES.leads.schema,
      handler: (input, ctx) => {
        const lead = ctx.store.c('leads').require(input.leadId);
        ctx.store.c('users').require(input.ownerId);
        assertActiveUser(ctx.store, input.ownerId);
        if (lead.ownerId === input.ownerId) throw new ActionError('CONFLICT', `Lead ${lead.id} is already owned by ${input.ownerId}`);
        return ctx.store.c('leads').update(lead.id, { ownerId: input.ownerId }).after as Lead;
      },
    }),

    patchAction({
      id: 'M03.A06', name: 'Set lead source',
      description: 'Correct or set where a lead came from (facebook_ads, google_ads, website_form, referral, organic, event, cold_outreach, partner).',
      synonyms: ['change lead source', 'fix attribution', 'mark lead as referral', 'tag lead origin'],
      entity: 'leads',
      input: z.object({ id: z.string(), source }),
      guard: (l) => assertOpen(l),
      apply: (_l, i) => ({ source: i.source }),
    }),

    patchAction({
      id: 'M03.A07', name: 'Record qualification answers',
      description: 'Save answers to qualification questions on an open lead (budget, timeline, need and so on). New answers are merged into existing ones; an existing key is overwritten.',
      synonyms: ['save qualification notes', 'log discovery answers', 'record budget and timeline', 'qualify lead answers'],
      entity: 'leads',
      input: z.object({ id: z.string(), answers: z.record(z.string().min(1).max(60), z.string().max(500)).refine((a) => Object.keys(a).length > 0, 'Provide at least one answer') }),
      guard: (l) => assertOpen(l),
      apply: (l, i) => ({ qualificationAnswers: { ...l.qualificationAnswers, ...i.answers } }),
    }),

    patchAction({
      id: 'M03.A08', name: 'Update lead score',
      description: 'Set a lead\'s score (0-100) directly with `score`, or change it relatively with `adjustBy` (can be negative). Exactly one of the two. The result must stay within 0-100.',
      synonyms: ['rescore lead', 'bump lead score', 'set lead rating', 'lower lead score'],
      entity: 'leads',
      input: z.object({
        id: z.string(),
        score: z.number().int().min(0).max(100).optional(),
        adjustBy: z.number().int().min(-100).max(100).optional(),
      }),
      guard: (l, i) => {
        if ((i.score === undefined) === (i.adjustBy === undefined)) throw new ActionError('VALIDATION', 'Provide exactly one of score or adjustBy');
        assertOpen(l);
        const next = i.score ?? l.score + (i.adjustBy ?? 0);
        if (next < 0 || next > 100) throw new ActionError('VALIDATION', `Resulting score ${next} is outside 0-100`);
      },
      apply: (l, i) => ({ score: i.score ?? l.score + (i.adjustBy ?? 0) }),
    }),

    transitionAction({
      id: 'M03.A09', name: 'Disqualify lead with reason',
      description: 'Mark an open lead as disqualified and record why. Converted leads cannot be disqualified.',
      synonyms: ['reject lead', 'lead not a fit', 'close lead as unqualified', 'drop this lead'],
      entity: 'leads', to: 'disqualified', from: OPEN_STATUSES, risk: 'destructive',
      input: z.object({ id: z.string(), reason: z.string().min(3).max(500) }),
      extra: (_l, i) => ({ disqualifiedReason: i.reason }),
    }),

    customAction({
      id: 'M03.A10', name: 'Convert lead to opportunity', kind: 'custom', risk: 'write', entity: 'leads',
      description: 'Turn an open lead (new, contacted or qualified) into an opportunity in a pipeline, mark the lead converted and link the two. Pipeline defaults to the first active pipeline and the stage to its first stage.',
      synonyms: ['promote lead to deal', 'create deal from lead', 'lead won over', 'turn this lead into an opportunity'],
      useWhen: 'An existing lead should become a deal. To create a deal with no lead use Create opportunity.',
      needs: ['M03.A03', 'M05.A03'],
      input: z.object({
        leadId: z.string(),
        pipelineId: z.string().optional(),
        stageId: z.string().optional().describe('a stage of the pipeline: its id, or its name (e.g. "Proposal")'),
        name: z.string().min(1).max(200).optional(),
        valueMinor: z.number().int().min(0).default(0).describe('deal value in minor units (cents/paise)'),
        currency: z.string().length(3).default('USD'),
        expectedCloseDate: iso.optional(),
      }),
      output: z.object({ lead: ENTITIES.leads.schema, opportunity: ENTITIES.opportunities.schema }),
      handler: (input, ctx) => {
        const { store } = ctx;
        const key = ctx.idempotencyKey;
        const lead = store.c('leads').require(input.leadId);
        if (key !== undefined) {
          const prior = store.idempotency.get(key);
          const opp = prior ? store.c('opportunities').get(prior) : undefined;
          if (opp) return { lead: store.c('leads').require(lead.id), opportunity: opp };
        }
        if (lead.status === 'converted') throw new ActionError('CONFLICT', `Lead ${lead.id} is already converted to ${lead.convertedOpportunityId}`);
        if (lead.status === 'disqualified') throw new ActionError('INVALID_TRANSITION', `Lead ${lead.id} is disqualified and cannot be converted`);
        const contact = store.c('contacts').require(lead.contactId);
        const pipeline = input.pipelineId
          ? store.c('pipelines').require(input.pipelineId)
          : store.c('pipelines').find((p) => !p.archived).sort((a, b) => a.id.localeCompare(b.id))[0];
        if (!pipeline) throw new ActionError('NOT_FOUND', 'No active pipeline exists');
        if (pipeline.archived) throw new ActionError('GUARD_FAILED', `Pipeline ${pipeline.id} is archived`);
        const stages = [...pipeline.stages].sort((a, b) => a.order - b.order);
        const stage = input.stageId ? findStage(stages, input.stageId) : stages[0];
        if (!stage) throw new ActionError('VALIDATION', input.stageId ? `Stage ${input.stageId} is not in pipeline ${pipeline.id}` : `Pipeline ${pipeline.id} has no stages`);
        const contactName = `${contact.firstName} ${contact.lastName}`.trim();
        const opportunity = store.c('opportunities').insert({
          name: input.name ?? `${contactName} (${lead.source.replace(/_/g, ' ')})`,
          contactId: lead.contactId, companyId: contact.companyId, leadId: lead.id,
          pipelineId: pipeline.id, stageId: stage.id, status: 'open',
          valueMinor: input.valueMinor, currency: input.currency.toUpperCase(),
          ownerId: lead.ownerId, expectedCloseDate: input.expectedCloseDate ?? null, lostReason: null, closedAt: null,
        });
        if (key !== undefined) store.idempotency.set(key, opportunity.id);
        const updated = store.c('leads').update(lead.id, { status: 'converted', convertedOpportunityId: opportunity.id }).after as Lead;
        return { lead: updated, opportunity };
      },
    }),
  ],
});
