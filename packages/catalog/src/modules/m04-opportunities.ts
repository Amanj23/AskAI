/**
 * M04 Opportunities. Catalog: "Track individual deals through the sales process."
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import type { EntityTypes, Store } from '@askai/store';
import {
  defineModule, getAction, searchAction, createAction, patchAction, transitionAction,
  eq, inList, gte, lte, contains,
} from '../factories/index.ts';
import { assertActiveUser, findStage, iso } from './_shared-a.ts';

type Opp = EntityTypes['opportunities'];
const oppStatus = z.enum(['open', 'won', 'lost']);

function assertOpen(o: Opp): void {
  if (o.status !== 'open') throw new ActionError('GUARD_FAILED', `Opportunity ${o.id} is ${o.status}; reopen it first`, { status: o.status });
}

/** Pipeline must be live and the stage must belong to it. */
/** The id of a stage of the pipeline, given by id or by name; throws if the pipeline has no such stage. */
function stageOf(store: Store, pipelineId: string, stageRef: string): string {
  const pipeline = store.c('pipelines').require(pipelineId);
  if (pipeline.archived) throw new ActionError('GUARD_FAILED', `Pipeline ${pipeline.id} is archived`);
  const stage = findStage(pipeline.stages, stageRef);
  if (!stage) {
    throw new ActionError('VALIDATION', `Stage ${stageRef} does not belong to pipeline ${pipeline.name} (${pipeline.id}); its stages are ${pipeline.stages.map((x) => x.name).join(', ')}`, { pipelineId, stageId: stageRef });
  }
  return stage.id;
}

const STAGE_REF = 'a stage of that pipeline: its id, or its name (e.g. "Proposal")';

export default defineModule({
  id: 'M04',
  key: 'opportunities',
  name: 'Opportunities',
  description: 'Track individual deals through the sales process.',
  entity: 'opportunities',
  stateMachine: { open: ['won', 'lost'], won: ['open'], lost: ['open'] },
  actions: [
    createAction({
      id: 'M04.A01', name: 'Create opportunity',
      description: 'Open a new deal for a contact in a pipeline stage with a value in minor units (cents/paise), optional owner, company and expected close date.',
      synonyms: ['add a deal', 'new sale', 'start an opportunity', 'log a deal'],
      overlapGroup: 'create',
      useWhen: 'A deal is being tracked directly. To turn an existing lead into a deal use Convert lead to opportunity.',
      needs: ['M01.A03', 'M05.A03', 'M48.A03'],
      entity: 'opportunities',
      input: z.object({
        name: z.string().min(1).max(200),
        contactId: z.string(),
        companyId: z.string().optional(),
        pipelineId: z.string(),
        stageId: z.string().describe(STAGE_REF),
        valueMinor: z.number().int().min(0).describe('deal value in minor units (cents/paise)'),
        currency: z.string().length(3).default('USD'),
        ownerId: z.string().optional(),
        expectedCloseDate: iso.optional(),
      }),
      refs: { contactId: 'contacts', companyId: 'companies', pipelineId: 'pipelines', ownerId: 'users' },
      validate: (input, ctx) => {
        if (ctx.store.c('contacts').require(input.contactId).archived) throw new ActionError('GUARD_FAILED', `Contact ${input.contactId} is archived`);
        stageOf(ctx.store, input.pipelineId, input.stageId);
        if (input.ownerId) assertActiveUser(ctx.store, input.ownerId);
      },
      build: (input, ctx) => ({
        name: input.name, contactId: input.contactId, companyId: input.companyId ?? null, leadId: null,
        pipelineId: input.pipelineId, stageId: stageOf(ctx.store, input.pipelineId, input.stageId), status: 'open' as const,
        valueMinor: input.valueMinor, currency: input.currency.toUpperCase(), ownerId: input.ownerId ?? null,
        expectedCloseDate: input.expectedCloseDate ?? null, lostReason: null, closedAt: null,
      }),
    }),

    getAction({
      id: 'M04.A02', name: 'Get opportunity details',
      description: 'Fetch one opportunity by id with stage, value, owner, status and close dates.',
      synonyms: ['show deal', 'open opportunity', 'deal info'],
      overlapGroup: 'get',
      useWhen: 'You already have an opportunity id. To find deals by filters use Search opportunities.',
      entity: 'opportunities',
    }),

    searchAction({
      id: 'M04.A03', name: 'Search opportunities',
      description: 'Find deals by name, status, pipeline, stage, owner, contact, company, value range, expected close window or created window.',
      synonyms: ['list deals', 'open deals', 'deals closing this month', 'big deals', 'won opportunities'],
      overlapGroup: 'search',
      useWhen: 'Looking for deals. For unqualified prospects use Search leads.',
      entity: 'opportunities',
      textFields: ['name'],
      filters: {
        status: eq('status', oppStatus),
        statuses: inList('status', z.array(oppStatus)),
        pipelineId: eq('pipelineId', z.string()),
        stageIds: inList('stageId', z.array(z.string())),
        ownerIds: inList('ownerId', z.array(z.string())),
        contactId: eq('contactId', z.string()),
        companyId: eq('companyId', z.string()),
        minValueMinor: gte('valueMinor', z.number().int()),
        maxValueMinor: lte('valueMinor', z.number().int()),
        closeFrom: gte('expectedCloseDate', iso),
        closeTo: lte('expectedCloseDate', iso),
        createdFrom: gte('createdAt', iso),
        createdTo: lte('createdAt', iso),
        closedFrom: gte('closedAt', iso),
        closedTo: lte('closedAt', iso),
        nameContains: contains('name', z.string()),
      },
      defaultSort: (a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id),
    }),

    patchAction({
      id: 'M04.A04', name: 'Update opportunity value',
      description: 'Change the monetary value (minor units, i.e. cents/paise) and optionally the currency of an open deal.',
      synonyms: ['change deal amount', 'revise deal value', 'update deal size', 'reprice opportunity'],
      entity: 'opportunities',
      input: z.object({ id: z.string(), valueMinor: z.number().int().min(0), currency: z.string().length(3).optional() }),
      guard: (o) => assertOpen(o),
      apply: (_o, i) => ({ valueMinor: i.valueMinor, ...(i.currency ? { currency: i.currency.toUpperCase() } : {}) }),
    }),

    patchAction({
      id: 'M04.A05', name: 'Move opportunity to stage',
      description: 'Move an open deal to another stage. The stage must belong to the deal\'s pipeline, or pass pipelineId to move it to another pipeline together with a stage of that pipeline.',
      synonyms: ['advance deal', 'change deal stage', 'push to negotiation', 'move card to'],
      needs: ['M05.A02'],
      entity: 'opportunities',
      input: z.object({ id: z.string(), stageId: z.string().describe(STAGE_REF), pipelineId: z.string().optional().describe('only when moving to a different pipeline') }),
      refs: { pipelineId: 'pipelines' },
      guard: (o, i, ctx) => {
        assertOpen(o);
        const pipelineId = i.pipelineId ?? o.pipelineId;
        const stageId = stageOf(ctx.store, pipelineId, i.stageId);
        if (pipelineId === o.pipelineId && stageId === o.stageId) throw new ActionError('CONFLICT', `Opportunity ${o.id} is already in stage ${i.stageId}`);
      },
      apply: (o, i, ctx) => {
        const pipelineId = i.pipelineId ?? o.pipelineId;
        return { stageId: stageOf(ctx.store, pipelineId, i.stageId), pipelineId };
      },
    }),

    patchAction({
      id: 'M04.A06', name: 'Assign opportunity owner',
      description: 'Set which active user owns a deal.',
      synonyms: ['reassign deal', 'change deal owner', 'give this deal to', 'hand over opportunity'],
      overlapGroup: 'assign_owner',
      useWhen: 'The record is an opportunity/deal. For leads, contacts, tasks or tickets use that module\'s assign action.',
      needs: ['M48.A03', 'M49.A09'],
      kind: 'link',
      entity: 'opportunities',
      input: z.object({ id: z.string(), ownerId: z.string() }),
      refs: { ownerId: 'users' },
      guard: (_o, i, ctx) => assertActiveUser(ctx.store, i.ownerId),
      apply: (_o, i) => ({ ownerId: i.ownerId }),
    }),

    patchAction({
      id: 'M04.A07', name: 'Set expected close date',
      description: 'Set or clear (null) when an open deal is expected to close.',
      synonyms: ['change close date', 'push out the deal', 'reschedule deal closing', 'expected closing'],
      entity: 'opportunities',
      input: z.object({ id: z.string(), expectedCloseDate: iso.nullable() }),
      guard: (o) => assertOpen(o),
      apply: (_o, i) => ({ expectedCloseDate: i.expectedCloseDate }),
    }),

    transitionAction({
      id: 'M04.A08', name: 'Mark opportunity won',
      description: 'Close an open deal as won and stamp the close time. Reopen it if this was a mistake.',
      synonyms: ['deal won', 'closed won', 'we got the deal', 'win opportunity'],
      needs: ['M04.A03'],
      entity: 'opportunities', to: 'won', from: ['open'],
      extra: (_o, _i, ctx) => ({ closedAt: ctx.clock.now().toISOString(), lostReason: null }),
    }),

    transitionAction({
      id: 'M04.A09', name: 'Mark opportunity lost',
      description: 'Close an open deal as lost with a reason and stamp the close time. Reopen it if this was a mistake.',
      synonyms: ['deal lost', 'closed lost', 'we lost the deal', 'lose opportunity'],
      needs: ['M04.A03'],
      entity: 'opportunities', to: 'lost', from: ['open'],
      input: z.object({ id: z.string(), reason: z.string().min(2).max(500) }),
      extra: (_o, i, ctx) => ({ closedAt: ctx.clock.now().toISOString(), lostReason: i.reason }),
    }),

    transitionAction({
      id: 'M04.A10', name: 'Reopen closed opportunity',
      description: 'Reopen a won or lost deal, clearing its close time and lost reason.',
      synonyms: ['undo won', 'undo lost', 'revive deal', 'reactivate opportunity'],
      entity: 'opportunities', to: 'open', from: ['won', 'lost'],
      extra: () => ({ closedAt: null, lostReason: null }),
    }),
  ],
});
