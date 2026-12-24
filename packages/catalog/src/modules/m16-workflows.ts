/**
 * M16 Workflows. Catalog: "Build and operate multi-step automations."
 * Steps are a typed discriminated union; times are RELATIVE numbers (dueInHours, delayHours), never dates.
 * Stored on the workflow as { id, order, type, config } with config = the step's fields minus `type`.
 * Edits are allowed only while draft or paused; publishing requires Validate workflow to pass.
 */
import { z } from 'zod';
import { ENTITIES } from '@askai/store';
import type { EntityTypes } from '@askai/store';
import { ActionError } from '@askai/core';
import {
  defineModule, getAction, searchAction, createAction, transitionAction, customAction, assertRef, eq, inList, contains,
} from '../factories/index.ts';
import { upd, type Ctx } from './_shared-b.ts';

type Workflow = EntityTypes['workflows'];
type StoredStep = Workflow['steps'][number];

const status = z.enum(['draft', 'published', 'paused']);

/** The typed step union (spike F1: relative times as numbers, never dates). */
export const workflowStepInput = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('create_task'),
    title: z.string().min(1).max(200),
    dueInHours: z.number().int().min(0).max(24 * 365).describe('hours after the step runs until the task is due'),
    ownerId: z.string().optional().describe('users id; default = contact owner'),
    priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
  }),
  z.object({ type: z.literal('send_email'), templateId: z.string().describe('active email messageTemplates id') }),
  z.object({ type: z.literal('send_sms'), templateId: z.string().describe('active sms messageTemplates id') }),
  z.object({ type: z.literal('wait'), delayHours: z.number().int().min(1).max(24 * 365).describe('hours to wait before the next step') }),
  z.object({ type: z.literal('add_tag'), tagId: z.string().describe('tags id') }),
]);
export type WorkflowStepInput = z.infer<typeof workflowStepInput>;

const toStored = (step: WorkflowStepInput, id: string, order: number): StoredStep => {
  const { type, ...config } = step;
  return { id, order, type, config };
};

/** Reference checks for a step (existence, channel, archived). Throws NOT_FOUND / GUARD_FAILED. */
function checkStepRefs(ctx: Ctx, step: WorkflowStepInput): void {
  if (step.type === 'send_email' || step.type === 'send_sms') {
    const t = assertRef(ctx.store, 'messageTemplates', step.templateId);
    const want = step.type === 'send_email' ? 'email' : 'sms';
    if (t.channel !== want) throw new ActionError('GUARD_FAILED', `Template ${t.id} is an ${t.channel} template; ${step.type} needs ${want}`);
    if (t.archived) throw new ActionError('GUARD_FAILED', `Template ${t.id} is archived`);
  } else if (step.type === 'add_tag') {
    assertRef(ctx.store, 'tags', step.tagId);
  } else if (step.type === 'create_task' && step.ownerId) {
    const u = assertRef(ctx.store, 'users', step.ownerId);
    if (u.status === 'deactivated') throw new ActionError('GUARD_FAILED', `${u.name} is deactivated`);
  }
}

const reindex = (steps: StoredStep[]): StoredStep[] => steps.map((s, order) => ({ ...s, order }));
const nextStepId = (steps: StoredStep[]): string => `ws_${steps.reduce((m, s) => Math.max(m, Number(/(\d+)$/.exec(s.id)?.[1] ?? 0)), 0) + 1}`;

function assertEditable(w: Workflow): void {
  if (w.status === 'published') throw new ActionError('GUARD_FAILED', `Workflow ${w.id} is published; pause it before changing steps`, { status: w.status });
}

export interface WorkflowIssue { stepId: string | null; severity: 'error' | 'warning'; message: string }

/** Validation used by Validate workflow and enforced by Publish workflow. */
export function validateWorkflowDef(ctx: Ctx, w: Workflow): WorkflowIssue[] {
  const issues: WorkflowIssue[] = [];
  const err = (stepId: string | null, message: string): void => { issues.push({ stepId, severity: 'error', message }); };
  const warn = (stepId: string | null, message: string): void => { issues.push({ stepId, severity: 'warning', message }); };
  if (w.steps.length === 0) err(null, 'Workflow has no steps');
  for (const s of w.steps) {
    const parsed = workflowStepInput.safeParse({ type: s.type, ...s.config });
    if (!parsed.success) {
      err(s.id, `Step ${s.order + 1} (${s.type}) is not valid: ${parsed.error.issues.map((x) => `${x.path.join('.') || 'config'} ${x.message}`).join('; ')}`);
      continue;
    }
    try {
      checkStepRefs(ctx, parsed.data);
    } catch (e) {
      err(s.id, `Step ${s.order + 1} (${s.type}): ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const last = w.steps[w.steps.length - 1];
  if (last?.type === 'wait') warn(last.id, 'Last step is a wait; nothing happens after it');
  if (w.triggerId === null) warn(null, 'No trigger is bound; the workflow will never start on its own');
  return issues;
}

const issueOut = z.object({ stepId: z.string().nullable(), severity: z.enum(['error', 'warning']), message: z.string() });
const wfOut = ENTITIES.workflows.schema;

export default defineModule({
  id: 'M16',
  key: 'workflows',
  name: 'Workflows',
  description: 'Build and operate multi-step automations.',
  entity: 'workflows',
  stateMachine: { draft: ['published'], published: ['paused'], paused: ['published'] },
  actions: [
    createAction({
      id: 'M16.A01', name: 'Create workflow',
      description: 'Create a draft automation with typed steps: create_task (title, dueInHours), send_email / send_sms (templateId), wait (delayHours), add_tag (tagId). Times are relative hour counts, never dates. Starts as draft; it runs nothing until published and bound to a trigger.',
      synonyms: ['build an automation', 'new workflow', 'set up an automation sequence', 'create follow-up automation', 'standing routine', 'every time this happens', 'do this automatically', 'recurring reminder'],
      overlapGroup: 'create',
      useWhen: 'Defining a reusable multi-step automation, including anything the user wants to keep happening on its own. For a single to-do use Create task; for audience blasts use Create campaign.',
      needs: ['M14.A03', 'M08.A02', 'M17.A01'],
      entity: 'workflows',
      input: z.object({
        name: z.string().min(1).max(160),
        steps: z.array(workflowStepInput).max(50).default([]),
      }),
      validate: (i, ctx) => { for (const s of i.steps) checkStepRefs(ctx, s); },
      build: (i) => ({
        name: i.name, status: 'draft' as const, triggerId: null,
        steps: i.steps.map((s, n) => toStored(s, `ws_${n + 1}`, n)),
      }),
    }),

    getAction({
      id: 'M16.A02', name: 'Get workflow definition',
      description: 'Fetch one workflow by id: status, bound trigger and its ordered steps with their config.',
      synonyms: ['show workflow', 'open automation', 'workflow steps'],
      overlapGroup: 'get',
      useWhen: 'You have a workflow id. For past runs use Get workflow execution history.',
      entity: 'workflows',
    }),

    searchAction({
      id: 'M16.A03', name: 'List workflows',
      description: 'List workflows, filtered by name text, status or bound trigger.',
      synonyms: ['show automations', 'find workflows', 'published workflows', 'which automations are paused'],
      overlapGroup: 'search',
      useWhen: 'Browsing or looking up workflows.',
      entity: 'workflows',
      textFields: ['name'],
      filters: {
        status: eq('status', status),
        statuses: inList('status', z.array(status)),
        triggerId: eq('triggerId', z.string()),
        name: contains('name', z.string()),
      },
      defaultSort: (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
    }),

    customAction({
      id: 'M16.A04', name: 'Add workflow step',
      description: 'Insert a typed step into a draft or paused workflow, at a 0-based position (default: the end). Later steps shift down. A published workflow must be paused first.',
      synonyms: ['append a step', 'add an action to the automation', 'insert step into workflow'],
      needs: ['M16.A03'],
      entity: 'workflows',
      risk: 'write',
      input: z.object({ id: z.string(), step: workflowStepInput, position: z.number().int().min(0).optional() }),
      output: wfOut,
      handler: (i, ctx) => {
        const w = assertRef(ctx.store, 'workflows', i.id);
        assertEditable(w);
        if (i.position !== undefined && i.position > w.steps.length) throw new ActionError('VALIDATION', `position ${i.position} is beyond the end (${w.steps.length} steps)`);
        checkStepRefs(ctx, i.step);
        const steps = [...w.steps];
        steps.splice(i.position ?? steps.length, 0, toStored(i.step, nextStepId(w.steps), 0));
        return upd(ctx, 'workflows', w.id, { steps: reindex(steps) });
      },
    }),

    customAction({
      id: 'M16.A05', name: 'Update workflow step',
      description: 'Replace one step of a draft or paused workflow with a new typed definition (its position and id stay). Send the complete new step, not a partial one.',
      synonyms: ['edit workflow step', 'change a step in the automation', 'modify step delay', 'swap the template in a step'],
      needs: ['M16.A02'],
      entity: 'workflows',
      risk: 'write',
      input: z.object({ id: z.string(), stepId: z.string(), step: workflowStepInput }),
      output: wfOut,
      handler: (i, ctx) => {
        const w = assertRef(ctx.store, 'workflows', i.id);
        assertEditable(w);
        const old = w.steps.find((s) => s.id === i.stepId);
        if (!old) throw new ActionError('NOT_FOUND', `Workflow ${w.id} has no step ${i.stepId}`, { stepIds: w.steps.map((s) => s.id) });
        checkStepRefs(ctx, i.step);
        return upd(ctx, 'workflows', w.id, { steps: w.steps.map((s) => (s.id === old.id ? toStored(i.step, old.id, old.order) : s)) });
      },
    }),

    customAction({
      id: 'M16.A06', name: 'Remove workflow step',
      description: 'Delete one step from a draft or paused workflow and renumber the rest. The step cannot be restored.',
      synonyms: ['delete a workflow step', 'drop step from automation', 'take out a step'],
      needs: ['M16.A02'],
      entity: 'workflows',
      risk: 'destructive',
      input: z.object({ id: z.string(), stepId: z.string() }),
      output: wfOut,
      handler: (i, ctx) => {
        const w = assertRef(ctx.store, 'workflows', i.id);
        assertEditable(w);
        if (!w.steps.some((s) => s.id === i.stepId)) throw new ActionError('NOT_FOUND', `Workflow ${w.id} has no step ${i.stepId}`, { stepIds: w.steps.map((s) => s.id) });
        return upd(ctx, 'workflows', w.id, { steps: reindex(w.steps.filter((s) => s.id !== i.stepId)) });
      },
    }),

    customAction({
      id: 'M16.A07', name: 'Validate workflow',
      description: 'Check a workflow without changing it. Errors (block publishing): no steps, a step with invalid or missing config, unknown/archived template, wrong template channel, unknown tag or deactivated owner. Warnings: ends on a wait, no trigger bound.',
      synonyms: ['check workflow', 'is this automation ready', 'lint workflow', 'dry-run validation'],
      needs: ['M16.A02'],
      entity: 'workflows',
      risk: 'read',
      input: z.object({ id: z.string() }),
      output: z.object({ workflowId: z.string(), valid: z.boolean(), errorCount: z.number(), warningCount: z.number(), issues: z.array(issueOut) }),
      handler: (i, ctx) => {
        const w = assertRef(ctx.store, 'workflows', i.id);
        const issues = validateWorkflowDef(ctx, w);
        const errorCount = issues.filter((x) => x.severity === 'error').length;
        return { workflowId: w.id, valid: errorCount === 0, errorCount, warningCount: issues.length - errorCount, issues };
      },
    }),

    transitionAction({
      id: 'M16.A08', name: 'Publish workflow',
      description: 'Publish a draft (or re-publish a paused) workflow so it can run when its trigger fires. Fails with GUARD_FAILED unless Validate workflow reports no errors.',
      synonyms: ['activate workflow', 'make automation live', 'turn the workflow on', 'go live with the workflow'],
      overlapGroup: 'publish',
      useWhen: 'Making a workflow live. For forms or surveys use their own publish action.',
      needs: ['M16.A07'],
      entity: 'workflows', to: 'published', from: ['draft', 'paused'], risk: 'external',
      guard: (w, _i, ctx) => {
        const errors = validateWorkflowDef(ctx, w).filter((x) => x.severity === 'error');
        if (errors.length) {
          throw new ActionError('GUARD_FAILED', `Workflow ${w.id} failed validation: ${errors.map((e) => e.message).join(' | ')}`, { issues: errors });
        }
      },
    }),

    transitionAction({
      id: 'M16.A09', name: 'Pause workflow',
      description: 'Pause a published workflow so triggers stop starting new runs. Steps can then be edited and it can be published again.',
      synonyms: ['stop the automation', 'turn workflow off temporarily', 'suspend workflow'],
      overlapGroup: 'status',
      useWhen: 'Stopping a published workflow. For campaigns use Pause campaign.',
      needs: ['M16.A03'],
      entity: 'workflows', to: 'paused', from: ['published'],
    }),

    customAction({
      id: 'M16.A10', name: 'Get workflow execution history',
      description: 'List a workflow\'s runs, newest first, with a status summary. Optional status filter (running, completed, failed) and contactId.',
      synonyms: ['workflow runs', 'did the automation run', 'automation run log', 'failed workflow runs'],
      needs: ['M16.A03'],
      entity: 'workflows',
      risk: 'read',
      input: z.object({
        id: z.string(), status: z.enum(['running', 'completed', 'failed']).optional(), contactId: z.string().optional(),
        limit: z.number().int().min(1).max(200).default(25), offset: z.number().int().min(0).default(0),
      }),
      output: z.object({
        items: z.array(ENTITIES.workflowRuns.schema), total: z.number(),
        summary: z.object({ running: z.number(), completed: z.number(), failed: z.number() }),
      }),
      handler: (i, ctx) => {
        assertRef(ctx.store, 'workflows', i.id);
        const all = ctx.store.c('workflowRuns').find((r) => r.workflowId === i.id);
        const summary = { running: 0, completed: 0, failed: 0 };
        for (const r of all) summary[r.status] += 1;
        const rows = all.filter((r) => (!i.status || r.status === i.status) && (!i.contactId || r.contactId === i.contactId))
          .sort((a, b) => b.startedAt.localeCompare(a.startedAt) || a.id.localeCompare(b.id));
        return { items: rows.slice(i.offset, i.offset + i.limit), total: rows.length, summary };
      },
    }),
  ],
});
