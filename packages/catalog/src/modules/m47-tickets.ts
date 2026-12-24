/**
 * M47 Support Tickets. Catalog: "Track customer issues and resolution work."
 * SLA definition (D-09): first-response target by priority = urgent 4h, high 8h, medium 24h, low 72h from createdAt.
 *  - answered: on_track if firstResponseAt <= deadline, else breached.
 *  - unanswered: breached when now > deadline; at_risk when 75% or more of the target has elapsed; else on_track.
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import {
  defineModule, getAction, searchAction, createAction, patchAction, customAction,
  eq, inList, gte, lte, derived, assertRef, emitExternal,
} from '../factories/index.ts';
import { ENTITIES } from '@askai/store';
import type { EntityTypes } from '@askai/store';
import type { Clock } from '@askai/core';

type Ticket = EntityTypes['tickets'];

const iso = z.string().describe('ISO-8601 date-time');
const priority = z.enum(['low', 'medium', 'high', 'urgent']);
const status = z.enum(['open', 'pending', 'resolved', 'closed']);
const slaStatus = z.enum(['on_track', 'at_risk', 'breached']);

export const SLA_TARGET_HOURS = { urgent: 4, high: 8, medium: 24, low: 72 } as const;
const AT_RISK_FRACTION = 0.75;
const HOUR = 3_600_000;

const TRANSITIONS: Record<string, string[]> = {
  open: ['pending', 'resolved', 'closed'],
  pending: ['open', 'resolved', 'closed'],
  resolved: ['open', 'closed'],
  closed: ['open'],
};

export function computeSla(t: Ticket, clock: Clock): {
  status: z.infer<typeof slaStatus>; targetHours: number; deadline: string; responded: boolean; msRemaining: number | null;
} {
  const targetHours = SLA_TARGET_HOURS[t.priority];
  const start = Date.parse(t.createdAt);
  const deadlineMs = start + targetHours * HOUR;
  const now = clock.now().getTime();
  const base = { targetHours, deadline: new Date(deadlineMs).toISOString() };
  if (t.firstResponseAt) {
    return { ...base, responded: true, msRemaining: null, status: Date.parse(t.firstResponseAt) <= deadlineMs ? 'on_track' : 'breached' };
  }
  const elapsed = now - start;
  const s = now > deadlineMs ? 'breached' : elapsed >= AT_RISK_FRACTION * targetHours * HOUR ? 'at_risk' : 'on_track';
  return { ...base, responded: false, msRemaining: deadlineMs - now, status: s };
}

function nextId(prefix: string, existing: { id: string }[]): string {
  const max = existing.reduce((m, x) => Math.max(m, Number(x.id.replace(/\D/g, '')) || 0), 0);
  return `${prefix}_${max + 1}`;
}

export default defineModule({
  id: 'M47',
  key: 'support_tickets',
  name: 'Support Tickets',
  description: 'Track customer issues and resolution work.',
  entity: 'tickets',
  stateMachine: TRANSITIONS,
  actions: [
    createAction({
      id: 'M47.A01', name: 'Create support ticket',
      description: 'Open a support ticket for a customer issue with an optional requester contact, owner and priority (default medium). The SLA clock starts now.',
      synonyms: ['log a support issue', 'open a ticket', 'raise a case', 'new helpdesk ticket'],
      overlapGroup: 'create',
      useWhen: 'A customer reported a problem. For internal to-dos use Create task.',
      needs: ['M01.A03', 'M48.A03'],
      entity: 'tickets',
      input: z.object({
        subject: z.string().min(1).max(200), description: z.string().max(5000).optional(),
        contactId: z.string().optional().describe('requester, contacts id'), ownerId: z.string().optional().describe('users id'),
        priority: priority.optional(),
      }),
      refs: { contactId: 'contacts', ownerId: 'users' },
      validate: (i, ctx) => {
        if (i.ownerId) {
          const o = ctx.store.c('users').require(i.ownerId);
          if (o.status !== 'active') throw new ActionError('GUARD_FAILED', `${o.name} is ${o.status} and cannot own tickets`);
        }
      },
      build: (i, ctx) => {
        const now = ctx.clock.now();
        const p = i.priority ?? 'medium';
        return {
          subject: i.subject, description: i.description ?? '', contactId: i.contactId ?? null, ownerId: i.ownerId ?? null,
          priority: p, status: 'open' as const, notes: [], replies: [],
          slaDueAt: new Date(now.getTime() + SLA_TARGET_HOURS[p] * HOUR).toISOString(), firstResponseAt: null,
        };
      },
    }),

    getAction({
      id: 'M47.A02', name: 'Get ticket details',
      description: 'Fetch one ticket by id with its notes, replies, owner, priority and SLA dates.',
      synonyms: ['show ticket', 'open ticket', 'ticket info'],
      overlapGroup: 'get',
      useWhen: 'You have a ticket id. For SLA verdict use Get ticket SLA status.',
      entity: 'tickets',
    }),

    searchAction({
      id: 'M47.A03', name: 'Search tickets',
      description: 'Find tickets by text, status, priority, owner, requester, creation window, unassigned, or computed SLA status (on_track / at_risk / breached). Statuses: open (waiting on the team), pending (waiting on the customer), resolved, closed. In everyday speech an "open" ticket is any unresolved one: use statuses [open, pending] unless the user means the open status itself.',
      synonyms: ['list tickets', 'open tickets', 'tickets breaching SLA', 'my support queue'],
      overlapGroup: 'search',
      useWhen: 'Looking for customer support issues. For internal to-dos use Search tasks.',
      entity: 'tickets',
      textFields: ['subject', 'description'],
      filters: {
        status: eq('status', status),
        statuses: inList('status', z.array(status)),
        priority: eq('priority', priority),
        priorities: inList('priority', z.array(priority)),
        ownerIds: inList('ownerId', z.array(z.string())),
        contactIds: inList('contactId', z.array(z.string())),
        createdFrom: gte('createdAt', iso),
        createdTo: lte('createdAt', iso),
        unassigned: derived(z.boolean(), (r, v) => ((r as Ticket).ownerId === null) === v),
        slaStatus: derived(slaStatus, (r, v, ctx) => computeSla(r as Ticket, ctx.clock).status === v),
      },
      defaultSort: (a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id),
    }),

    patchAction({
      id: 'M47.A04', name: 'Assign ticket owner',
      description: 'Set which active user owns a ticket. Closed tickets cannot be reassigned.',
      synonyms: ['reassign ticket', 'give ticket to agent', 'assign case'],
      overlapGroup: 'assign_owner',
      useWhen: 'The record is a support ticket.',
      needs: ['M48.A03', 'M49.A09'],
      kind: 'link',
      entity: 'tickets',
      input: z.object({ id: z.string(), ownerId: z.string() }),
      refs: { ownerId: 'users' },
      guard: (t, i, ctx) => {
        if (t.status === 'closed') throw new ActionError('GUARD_FAILED', `Ticket ${t.id} is closed`);
        const u = ctx.store.c('users').require(i.ownerId);
        if (u.status !== 'active') throw new ActionError('GUARD_FAILED', `${u.name} is ${u.status}`);
      },
      apply: (_t, i) => ({ ownerId: i.ownerId }),
    }),

    patchAction({
      id: 'M47.A05', name: 'Set ticket priority',
      description: 'Change a ticket\'s priority (low, medium, high, urgent). This changes its SLA target; the due date is recalculated from creation time. Closed tickets cannot be changed.',
      synonyms: ['escalate ticket', 'make ticket urgent', 'lower ticket priority', 'bump priority'],
      entity: 'tickets',
      input: z.object({ id: z.string(), priority }),
      guard: (t) => { if (t.status === 'closed') throw new ActionError('GUARD_FAILED', `Ticket ${t.id} is closed`); },
      apply: (t, i) => ({
        priority: i.priority, slaDueAt: new Date(Date.parse(t.createdAt) + SLA_TARGET_HOURS[i.priority] * HOUR).toISOString(),
      }),
    }),

    patchAction({
      id: 'M47.A06', name: 'Update ticket status',
      description: 'Move a ticket through its workflow: open -> pending/resolved/closed, pending -> open/resolved/closed, resolved -> open/closed, closed -> open.',
      synonyms: ['resolve ticket', 'close ticket', 'reopen ticket', 'put ticket on pending'],
      overlapGroup: 'status',
      useWhen: 'Changing the status of a support ticket.',
      kind: 'transition',
      entity: 'tickets',
      input: z.object({ id: z.string(), status }),
      guard: (t, i) => {
        if (t.status === i.status) throw new ActionError('CONFLICT', `Ticket ${t.id} is already ${i.status}`);
        if (!TRANSITIONS[t.status]!.includes(i.status)) {
          throw new ActionError('INVALID_TRANSITION', `Cannot move ticket ${t.id} from ${t.status} to ${i.status}`, { from: t.status, to: i.status });
        }
      },
      apply: (_t, i) => ({ status: i.status }),
    }),

    patchAction({
      id: 'M47.A07', name: 'Add internal ticket note',
      description: 'Add a private note to a ticket, visible to staff only (the requester is never contacted). Author defaults to the acting user.',
      synonyms: ['comment on ticket internally', 'private note on ticket', 'log ticket note'],
      overlapGroup: 'create',
      useWhen: 'Staff-only note on a ticket. To write to the customer use Reply to ticket requester.',
      entity: 'tickets',
      input: z.object({ id: z.string(), body: z.string().min(1).max(5000), authorId: z.string().optional().describe('users id; defaults to the actor') }),
      refs: { authorId: 'users' },
      apply: (t, i, ctx) => ({
        notes: [...t.notes, { id: nextId('tn', t.notes), authorId: i.authorId ?? ctx.actor.userId, body: i.body, at: ctx.clock.now().toISOString() }],
      }),
    }),

    customAction({
      id: 'M47.A08', name: 'Reply to ticket requester',
      description: 'Email a reply to the ticket\'s requester (simulated outbox). External. Requires a linked contact with an email and a non-closed ticket. Records the reply, sets the first-response time if empty, and moves an open ticket to pending (waiting on the customer).',
      synonyms: ['respond to customer', 'answer ticket', 'email the requester', 'send ticket reply'],
      overlapGroup: 'send',
      useWhen: 'Writing to the customer about a ticket. For staff-only comments use Add internal ticket note.',
      needs: ['M47.A03'],
      kind: 'patch', entity: 'tickets', risk: 'external', idempotent: false,
      input: z.object({ id: z.string(), body: z.string().min(1).max(10000), authorId: z.string().optional().describe('users id; defaults to the actor') }),
      output: ENTITIES.tickets.schema,
      handler: (i, ctx) => {
        const t = assertRef(ctx.store, 'tickets', i.id);
        if (i.authorId) assertRef(ctx.store, 'users', i.authorId);
        if (t.status === 'closed') throw new ActionError('GUARD_FAILED', `Ticket ${t.id} is closed; reopen it first`);
        if (!t.contactId) throw new ActionError('GUARD_FAILED', `Ticket ${t.id} has no requester; link a contact first`);
        const c = assertRef(ctx.store, 'contacts', t.contactId);
        if (!c.email) throw new ActionError('GUARD_FAILED', `Contact ${c.id} has no email address`);
        if (c.communicationPreferences.emailUnsubscribedAt) throw new ActionError('GUARD_FAILED', `Contact ${c.id} is unsubscribed from email`);
        const now = ctx.clock.now().toISOString();
        emitExternal(ctx, 'email', { kind: 'ticket_reply', ticketId: t.id, contactId: c.id, to: c.email, subject: `Re: ${t.subject}`, body: i.body });
        return ctx.store.c('tickets').update(t.id, {
          replies: [...t.replies, { id: nextId('tr', t.replies), authorId: i.authorId ?? ctx.actor.userId, body: i.body, at: now }],
          firstResponseAt: t.firstResponseAt ?? now,
          ...(t.status === 'open' ? { status: 'pending' as const } : {}),
        }).after!;
      },
    }),

    patchAction({
      id: 'M47.A09', name: 'Link ticket to contact',
      description: 'Set (or change) the requester contact of a ticket.',
      synonyms: ['attach contact to ticket', 'set ticket requester', 'who raised this ticket'],
      needs: ['M01.A03'],
      kind: 'link',
      entity: 'tickets',
      input: z.object({ id: z.string(), contactId: z.string() }),
      refs: { contactId: 'contacts' },
      guard: (t, i) => { if (t.contactId === i.contactId) throw new ActionError('CONFLICT', `Ticket ${t.id} is already linked to ${i.contactId}`); },
      apply: (_t, i) => ({ contactId: i.contactId }),
    }),

    customAction({
      id: 'M47.A10', name: 'Get ticket SLA status',
      description: 'Compute a ticket\'s first-response SLA: target by priority (urgent 4h, high 8h, medium 24h, low 72h from creation), deadline, and status on_track / at_risk (75%+ of target elapsed) / breached.',
      synonyms: ['is ticket within SLA', 'ticket deadline', 'sla breach check', 'how long until ticket breaches'],
      needs: ['M47.A03'],
      entity: 'tickets', risk: 'read',
      input: z.object({ id: z.string().describe('tickets id') }),
      output: z.object({
        ticketId: z.string(), priority, status: slaStatus, targetHours: z.number(), deadline: z.string(),
        responded: z.boolean(), firstResponseAt: z.string().nullable(), minutesRemaining: z.number().nullable(),
      }),
      handler: (i, ctx) => {
        const t = assertRef(ctx.store, 'tickets', i.id);
        const s = computeSla(t, ctx.clock);
        return {
          ticketId: t.id, priority: t.priority, status: s.status, targetHours: s.targetHours, deadline: s.deadline,
          responded: s.responded, firstResponseAt: t.firstResponseAt, minutesRemaining: s.msRemaining === null ? null : Math.round(s.msRemaining / 60000),
        };
      },
    }),
  ],
});
