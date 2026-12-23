/**
 * M06 Tasks: REFERENCE MODULE. Other module files follow this shape (docs/MODULE-GUIDE.md).
 * Catalog: "Organize work, deadlines, and assignments."
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import {
  defineModule, getAction, searchAction, createAction, patchAction, transitionAction,
  eq, inList, gte, lte, derived,
} from '../factories/index.ts';

const iso = z.string().describe('ISO-8601 date-time');
const priority = z.enum(['low', 'medium', 'high', 'urgent']);
const entityRef = z.object({ entity: z.string(), id: z.string() });

export default defineModule({
  id: 'M06',
  key: 'tasks',
  name: 'Tasks',
  description: 'Organize work, deadlines, and assignments.',
  entity: 'tasks',
  stateMachine: { open: ['completed', 'cancelled'], completed: ['open'], cancelled: ['open'] },
  actions: [
    createAction({
      id: 'M06.A01', name: 'Create task',
      description: 'Create a to-do item with an optional owner, due date, priority and a link to the contact or record it is about.',
      synonyms: ['add a to-do', 'remind me to', 'create a follow-up', 'new task'],
      needs: ['M48.A03', 'M01.A03'],
      entity: 'tasks',
      input: z.object({
        title: z.string().min(1).max(200),
        description: z.string().max(2000).optional(),
        ownerId: z.string().optional().describe('users id'),
        contactId: z.string().optional().describe('contacts id'),
        relatedEntity: entityRef.optional().describe('the record this task is about, e.g. {entity:"leads", id}'),
        dueAt: iso.optional(),
        priority: priority.optional(),
      }),
      refs: { ownerId: 'users', contactId: 'contacts' },
      validate: (input, ctx) => {
        const rel = input.relatedEntity;
        if (rel) {
          if (!ctx.store.has(rel.entity)) throw new ActionError('VALIDATION', `Unknown entity type ${rel.entity}`);
          ctx.store.c(rel.entity).require(rel.id);
        }
        if (input.ownerId) {
          const owner = ctx.store.c('users').require(input.ownerId);
          if (owner.status !== 'active') throw new ActionError('GUARD_FAILED', `${owner.name} is ${owner.status} and cannot own tasks`);
        }
      },
      build: (input) => ({
        title: input.title,
        description: input.description ?? '',
        contactId: input.contactId ?? null,
        relatedEntity: input.relatedEntity ?? null,
        ownerId: input.ownerId ?? null,
        dueAt: input.dueAt ?? null,
        priority: input.priority ?? 'medium',
        status: 'open' as const,
        completedAt: null,
      }),
    }),

    getAction({
      id: 'M06.A02', name: 'Get task details',
      description: 'Fetch one task by id with its owner, due date, status and linked record.',
      synonyms: ['show task', 'open task', 'task info'],
      entity: 'tasks',
    }),

    searchAction({
      id: 'M06.A03', name: 'Search tasks',
      description: 'Find tasks by text, owner, status, priority, due window, linked contact or record, or overdue.',
      synonyms: ['list tasks', 'my to-dos', 'what is due', 'overdue tasks', 'open tasks', "someone's tasks", 'tasks assigned to a person'],
      overlapGroup: 'search',
      useWhen: 'Looking for to-do items. For support issues use Search tickets; for calendar meetings use Search appointments.',
      entity: 'tasks',
      textFields: ['title', 'description'],
      filters: {
        status: eq('status', z.enum(['open', 'completed', 'cancelled'])),
        statuses: inList('status', z.array(z.enum(['open', 'completed', 'cancelled']))),
        ownerIds: inList('ownerId', z.array(z.string())),
        contactIds: inList('contactId', z.array(z.string())),
        priority: eq('priority', priority),
        dueAfter: gte('dueAt', iso),
        dueBefore: lte('dueAt', iso),
        relatedEntityIds: derived(z.array(z.string()), (rec, ids) => {
          const rel = rec.relatedEntity as { id?: string } | null;
          return !!rel?.id && ids.includes(rel.id);
        }),
        overdue: derived(z.boolean().describe('open and due before now'), (rec, value, ctx) => {
          const due = typeof rec.dueAt === 'string' ? Date.parse(rec.dueAt) : NaN;
          const isOverdue = rec.status === 'open' && !Number.isNaN(due) && due < ctx.clock.now().getTime();
          return isOverdue === value;
        }),
      },
      defaultSort: (a, b) => (a.dueAt ?? '9999').localeCompare(b.dueAt ?? '9999') || a.id.localeCompare(b.id),
    }),

    patchAction({
      id: 'M06.A04', name: 'Update task description',
      description: "Replace a task's description text (and optionally its title).",
      synonyms: ['edit task', 'change task notes', 'rename task'],
      entity: 'tasks',
      input: z.object({ id: z.string(), description: z.string().max(2000), title: z.string().min(1).max(200).optional() }),
      apply: (_t, i) => ({ description: i.description, ...(i.title ? { title: i.title } : {}) }),
    }),

    patchAction({
      id: 'M06.A05', name: 'Assign task owner',
      description: 'Set which user owns an open task.',
      synonyms: ['reassign task', 'give this task to', 'delegate task'],
      overlapGroup: 'assign_owner',
      useWhen: 'The record is a task. For leads, contacts, opportunities, conversations or tickets use that module\'s assign action.',
      needs: ['M48.A03', 'M49.A09', 'M06.A03'],
      kind: 'link',
      entity: 'tasks',
      input: z.object({ id: z.string(), ownerId: z.string() }),
      refs: { ownerId: 'users' },
      guard: (t, i, ctx) => {
        if (t.status !== 'open') throw new ActionError('GUARD_FAILED', `Task ${t.id} is ${t.status}; only open tasks can be reassigned`);
        const u = ctx.store.c('users').require(i.ownerId);
        if (u.status !== 'active') throw new ActionError('GUARD_FAILED', `${u.name} is ${u.status}`);
      },
      apply: (_t, i) => ({ ownerId: i.ownerId }),
    }),

    patchAction({
      id: 'M06.A06', name: 'Set task due date',
      description: 'Change when an open task is due.',
      synonyms: ['reschedule task', 'move due date', 'push task to'],
      entity: 'tasks',
      input: z.object({ id: z.string(), dueAt: iso }),
      guard: (t) => { if (t.status !== 'open') throw new ActionError('GUARD_FAILED', `Task ${t.id} is ${t.status}`); },
      apply: (_t, i) => ({ dueAt: i.dueAt }),
    }),

    patchAction({
      id: 'M06.A07', name: 'Set task priority',
      description: 'Change the priority of a task (low, medium, high, urgent).',
      synonyms: ['make task urgent', 'lower priority', 'prioritise task'],
      entity: 'tasks',
      input: z.object({ id: z.string(), priority }),
      apply: (_t, i) => ({ priority: i.priority }),
    }),

    transitionAction({
      id: 'M06.A08', name: 'Mark task complete',
      description: 'Mark an open task as done.',
      synonyms: ['complete task', 'tick off', 'done with task', 'close task'],
      entity: 'tasks', to: 'completed', from: ['open'],
      extra: (_t, _i, ctx) => ({ completedAt: ctx.clock.now().toISOString() }),
    }),

    transitionAction({
      id: 'M06.A09', name: 'Reopen task',
      description: 'Reopen a completed or cancelled task.',
      synonyms: ['undo complete', 'reactivate task', 'mark task as not done'],
      entity: 'tasks', to: 'open', from: ['completed', 'cancelled'],
      extra: () => ({ completedAt: null }),
    }),

    transitionAction({
      id: 'M06.A10', name: 'Cancel task',
      description: 'Cancel an open task. It is kept with status cancelled and can be reopened.',
      synonyms: ['drop task', 'remove task', 'call off task'],
      overlapGroup: 'cancel',
      useWhen: 'The thing to cancel is a task, not an appointment, order, subscription, scheduled message or payment request.',
      entity: 'tasks', to: 'cancelled', from: ['open'], risk: 'destructive',
    }),
  ],
});
