/**
 * M17 Event Triggers. Catalog: "Connect incoming events to workflow execution."
 * A trigger is created DISABLED. It can only be enabled once it is bound to a published workflow.
 * Conditions are FilterCond[] evaluated against the event payload with the shared matcher (matchAll).
 */
import { z } from 'zod';
import { ActionError, matchAll } from '@askai/core';
import {
  defineModule, getAction, searchAction, createAction, patchAction, customAction, assertRef, eq, contains, gte, lte,
} from '../factories/index.ts';
import { iso, upd, type Ctx } from './_shared-b.ts';

export const EVENT_TYPES = [
  'lead.created', 'lead.status_changed', 'contact.created', 'contact.tag_added', 'contact.birthday', 'form.submitted',
  'survey.submitted', 'appointment.booked', 'appointment.completed', 'appointment.cancelled', 'opportunity.won', 'opportunity.lost',
  'invoice.overdue', 'invoice.paid', 'payment.received', 'payment.failed', 'order.fulfilled',
] as const;
const eventType = z.enum(EVENT_TYPES).describe('event that fires the trigger');

const condition = z.object({
  field: z.string().min(1).describe('payload field, dot paths allowed, e.g. "formId" or "tag.name"'),
  op: z.enum(['eq', 'neq', 'in', 'nin', 'gt', 'gte', 'lt', 'lte', 'contains', 'exists']),
  value: z.unknown().optional(),
});
const conditions = z.array(condition).max(20);

const trgOut = z.object({ id: z.string(), enabled: z.boolean() }).passthrough();

/** Binds a trigger to a workflow, keeping both sides (trigger.workflowId, workflow.triggerId) consistent. */
function bind(ctx: Ctx, triggerId: string, workflowId: string): void {
  const wf = assertRef(ctx.store, 'workflows', workflowId);
  if (wf.triggerId && wf.triggerId !== triggerId) {
    throw new ActionError('CONFLICT', `Workflow ${wf.id} is already bound to trigger ${wf.triggerId}`, { triggerId: wf.triggerId });
  }
  const trg = assertRef(ctx.store, 'eventTriggers', triggerId);
  if (trg.workflowId && trg.workflowId !== workflowId) {
    const prev = ctx.store.c('workflows').get(trg.workflowId);
    if (prev && prev.triggerId === triggerId) upd(ctx, 'workflows', prev.id, { triggerId: null });
  }
  upd(ctx, 'workflows', wf.id, { triggerId });
  upd(ctx, 'eventTriggers', triggerId, { workflowId });
}

export default defineModule({
  id: 'M17',
  key: 'event_triggers',
  name: 'Event Triggers',
  description: 'Connect incoming events to workflow execution.',
  entity: 'eventTriggers',
  actions: [
    createAction({
      id: 'M17.A01', name: 'Create event trigger',
      description: 'Create an event trigger for an event type (e.g. lead.created, form.submitted, appointment.booked, invoice.overdue, contact.tag_added, payment.failed) with optional conditions and an optional workflow. It is always created DISABLED; use Enable trigger once it is bound to a published workflow.',
      synonyms: ['set up a trigger', 'when this happens start a workflow', 'new automation trigger', 'listen for an event'],
      overlapGroup: 'create',
      useWhen: 'Defining when an automation should start. The workflow itself is built with Create workflow.',
      needs: ['M16.A03'],
      entity: 'eventTriggers',
      input: z.object({
        name: z.string().min(1).max(160),
        eventType,
        conditions: conditions.optional(),
        workflowId: z.string().optional().describe('workflows id to run; can be bound later'),
      }),
      refs: { workflowId: 'workflows' },
      validate: (i, ctx) => {
        if (i.workflowId) {
          const wf = ctx.store.c('workflows').require(i.workflowId);
          if (wf.triggerId) throw new ActionError('CONFLICT', `Workflow ${wf.id} is already bound to trigger ${wf.triggerId}`, { triggerId: wf.triggerId });
        }
      },
      build: (i) => ({ name: i.name, eventType: i.eventType, conditions: i.conditions ?? [], workflowId: i.workflowId ?? null, enabled: false }),
    }),

    getAction({
      id: 'M17.A02', name: 'Get trigger configuration',
      description: 'Fetch one event trigger by id: event type, conditions, bound workflow and whether it is enabled.',
      synonyms: ['show trigger', 'trigger settings', 'open trigger'],
      overlapGroup: 'get',
      useWhen: 'You have a trigger id. For its past firings use Get trigger firing history.',
      entity: 'eventTriggers',
    }),

    searchAction({
      id: 'M17.A03', name: 'List event triggers',
      description: 'List event triggers, filtered by name text, event type, enabled state or bound workflow.',
      synonyms: ['show triggers', 'find triggers', 'enabled triggers', 'which triggers fire on form submit'],
      overlapGroup: 'search',
      useWhen: 'Browsing or looking up triggers.',
      entity: 'eventTriggers',
      textFields: ['name'],
      filters: {
        eventType: eq('eventType', z.string()),
        enabled: eq('enabled', z.boolean()),
        workflowId: eq('workflowId', z.string()),
        name: contains('name', z.string()),
      },
      defaultSort: (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
    }),

    patchAction({
      id: 'M17.A04', name: 'Set trigger event type',
      description: 'Change which event fires a trigger. Existing conditions are kept, so re-check them against the new event\'s payload.',
      synonyms: ['change trigger event', 'fire on a different event', 'switch the trigger to'],
      needs: ['M17.A03'],
      entity: 'eventTriggers',
      input: z.object({ id: z.string(), eventType }),
      guard: (t, i) => { if (t.eventType === i.eventType) throw new ActionError('CONFLICT', `Trigger ${t.id} already listens to ${t.eventType}`); },
      apply: (_t, i) => ({ eventType: i.eventType }),
    }),

    patchAction({
      id: 'M17.A05', name: 'Update trigger conditions',
      description: 'Replace a trigger\'s conditions (field/op/value rules on the event payload). An empty list means fire on every event of the type.',
      synonyms: ['change trigger filters', 'only fire when', 'edit trigger rules', 'set trigger criteria'],
      needs: ['M17.A03'],
      entity: 'eventTriggers',
      input: z.object({ id: z.string(), conditions }),
      apply: (_t, i) => ({ conditions: i.conditions }),
    }),

    customAction({
      id: 'M17.A06', name: 'Bind trigger to workflow',
      description: 'Connect a trigger to the workflow it should start. Updates both records. A workflow can have only one trigger; a trigger previously bound elsewhere is moved.',
      synonyms: ['attach trigger to workflow', 'link trigger to automation', 'run this workflow on this trigger'],
      useWhen: 'Connecting an existing trigger to an existing workflow.',
      needs: ['M17.A03', 'M16.A03'],
      entity: 'eventTriggers',
      kind: 'link',
      risk: 'write',
      input: z.object({ id: z.string(), workflowId: z.string() }),
      output: trgOut,
      handler: (i, ctx) => {
        const t = assertRef(ctx.store, 'eventTriggers', i.id);
        if (t.workflowId === i.workflowId) throw new ActionError('CONFLICT', `Trigger ${t.id} is already bound to ${i.workflowId}`);
        bind(ctx, t.id, i.workflowId);
        return assertRef(ctx.store, 'eventTriggers', t.id);
      },
    }),

    customAction({
      id: 'M17.A07', name: 'Enable trigger',
      description: 'Turn a trigger on so matching events start its workflow. Requires a bound workflow that is published (GUARD_FAILED otherwise). Already-enabled triggers return CONFLICT.',
      synonyms: ['activate trigger', 'switch the trigger on', 'turn on automation trigger', 'make trigger live'],
      overlapGroup: 'status',
      useWhen: 'Turning a trigger on. Disabling uses Disable trigger.',
      needs: ['M17.A03', 'M16.A08'],
      entity: 'eventTriggers',
      kind: 'transition',
      risk: 'external',
      input: z.object({ id: z.string() }),
      output: trgOut,
      handler: (i, ctx) => {
        const t = assertRef(ctx.store, 'eventTriggers', i.id);
        if (t.enabled) throw new ActionError('CONFLICT', `Trigger ${t.id} is already enabled`);
        if (!t.workflowId) throw new ActionError('GUARD_FAILED', `Trigger ${t.id} has no workflow; bind one first`);
        const wf = assertRef(ctx.store, 'workflows', t.workflowId);
        if (wf.status !== 'published') throw new ActionError('GUARD_FAILED', `Workflow ${wf.id} is ${wf.status}; publish it before enabling the trigger`, { workflowStatus: wf.status });
        return upd(ctx, 'eventTriggers', t.id, { enabled: true });
      },
    }),

    customAction({
      id: 'M17.A08', name: 'Disable trigger',
      description: 'Turn a trigger off so events no longer start its workflow. Configuration is kept and it can be enabled again.',
      synonyms: ['deactivate trigger', 'switch trigger off', 'stop the trigger', 'turn off automation trigger'],
      overlapGroup: 'status',
      useWhen: 'Turning a trigger off. Enabling uses Enable trigger.',
      needs: ['M17.A03'],
      entity: 'eventTriggers',
      kind: 'transition',
      risk: 'write',
      input: z.object({ id: z.string() }),
      output: trgOut,
      handler: (i, ctx) => {
        const t = assertRef(ctx.store, 'eventTriggers', i.id);
        if (!t.enabled) throw new ActionError('CONFLICT', `Trigger ${t.id} is already disabled`);
        return upd(ctx, 'eventTriggers', t.id, { enabled: false });
      },
    }),

    customAction({
      id: 'M17.A09', name: 'Test trigger with sample event',
      description: 'Dry-run a trigger against a sample payload: evaluates its conditions (field/op/value on the payload) and logs a test firing. Works on disabled triggers; never starts a workflow run or sends anything.',
      synonyms: ['simulate an event', 'try the trigger', 'would this event fire', 'test trigger conditions'],
      needs: ['M17.A03'],
      entity: 'triggerFirings',
      risk: 'write',
      input: z.object({ id: z.string(), sampleEvent: z.record(z.string(), z.unknown()).default({}).describe('event payload fields, e.g. {"formId":"frm_0001"}') }),
      output: z.object({
        matched: z.boolean(), wouldRunWorkflowId: z.string().nullable(), failedConditions: z.array(z.string()),
        firing: z.object({ id: z.string() }).passthrough(),
      }),
      handler: (i, ctx) => {
        const t = assertRef(ctx.store, 'eventTriggers', i.id);
        const payload = { ...i.sampleEvent, eventType: t.eventType, sample: true };
        const failed = t.conditions.filter((c) => !matchAll(payload, [c], ctx.clock)).map((c) => `${c.field} ${c.op}${c.value === undefined ? '' : ` ${JSON.stringify(c.value)}`}`);
        const matched = failed.length === 0;
        const firing = ctx.store.c('triggerFirings').insert({
          triggerId: t.id, firedAt: ctx.clock.now().toISOString(), payload, matched, runId: null, test: true,
        });
        return { matched, wouldRunWorkflowId: matched ? t.workflowId : null, failedConditions: failed, firing };
      },
    }),

    searchAction({
      id: 'M17.A10', name: 'Get trigger firing history',
      description: 'List when a trigger fired: time, payload, whether its conditions matched, the workflow run it started (if any) and whether it was a test. Filter by triggerId, matched, test or time window. Newest first.',
      synonyms: ['trigger log', 'when did the trigger fire', 'trigger run history', 'trigger fired recently'],
      needs: ['M17.A03'],
      entity: 'triggerFirings',
      textFields: ['id'],
      filters: {
        triggerId: eq('triggerId', z.string()),
        matched: eq('matched', z.boolean()),
        test: eq('test', z.boolean()),
        firedFrom: gte('firedAt', iso),
        firedTo: lte('firedAt', iso),
      },
      defaultSort: (a, b) => b.firedAt.localeCompare(a.firedAt) || a.id.localeCompare(b.id),
    }),
  ],
});
