/**
 * M24 Events. Catalog: "Manage group sessions and registrations."
 * Seats = capacity. "Seats taken" = registrations with status registered or checked_in.
 * Registering when the event is full puts the contact on the waitlist; promotion needs a free seat.
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import type { HandlerContext } from '@askai/core';
import { ENTITIES } from '@askai/store';
import type { EntityTypes, Store } from '@askai/store';
import {
  defineModule, getAction, searchAction, createAction, patchAction, customAction, assertRef,
  eq, inList, gte, lte,
} from '../factories/index.ts';
import { iso, parseRange, nowMs } from './_shared-m21-30.ts';

type Ev = EntityTypes['events'];
type Reg = EntityTypes['eventRegistrations'];
type Ctx = HandlerContext<Store>;

const regOut = ENTITIES.eventRegistrations.schema;
const ACTIVE: Reg['status'][] = ['registered', 'waitlisted', 'checked_in'];

export function seatsTaken(store: Store, eventId: string): number {
  return store.c('eventRegistrations').count((r) => r.eventId === eventId && (r.status === 'registered' || r.status === 'checked_in'));
}

/** Event must be published and not yet over to take registrations. */
function assertOpenForRegistration(ctx: Ctx, ev: Ev): void {
  if (ev.status !== 'published') throw new ActionError('GUARD_FAILED', `Event ${ev.name} is ${ev.status}; only published events take registrations`);
  if (Date.parse(ev.endAt) < nowMs(ctx)) throw new ActionError('GUARD_FAILED', `Event ${ev.name} has already ended`);
}

function assertNotAlreadyRegistered(ctx: Ctx, eventId: string, contactId: string): void {
  const dup = ctx.store.c('eventRegistrations').find((r) => r.eventId === eventId && r.contactId === contactId && ACTIVE.includes(r.status))[0];
  if (dup) throw new ActionError('CONFLICT', `Contact ${contactId} is already ${dup.status} for this event`, { registrationId: dup.id });
}

function assertContactUsable(ctx: Ctx, contactId: string): void {
  const c = assertRef(ctx.store, 'contacts', contactId);
  if (c.archived) throw new ActionError('GUARD_FAILED', `Contact ${contactId} is archived`);
}

const regRef = z.object({
  id: z.string().optional().describe('eventRegistrations id'),
  eventId: z.string().optional().describe('events id (with contactId, instead of id)'),
  contactId: z.string().optional().describe('contacts id (with eventId, instead of id)'),
});

/** Finds a registration by id, or by event + contact (the live one: waitlisted, registered or checked in). */
function resolveReg(ctx: Ctx, input: z.infer<typeof regRef>): Reg {
  if (input.id) return assertRef(ctx.store, 'eventRegistrations', input.id);
  if (!input.eventId || !input.contactId) throw new ActionError('VALIDATION', 'Pass id, or both eventId and contactId');
  assertRef(ctx.store, 'events', input.eventId);
  assertRef(ctx.store, 'contacts', input.contactId);
  const live = ctx.store.c('eventRegistrations').find((r) => r.eventId === input.eventId && r.contactId === input.contactId && ACTIVE.includes(r.status))[0];
  if (!live) throw new ActionError('NOT_FOUND', `Contact ${input.contactId} has no active registration for event ${input.eventId}`);
  return live;
}

/** Shared state change for registrations: validates the source status, runs the guard, applies the patch. */
function moveReg(ctx: Ctx, reg: Reg, to: Reg['status'], from: Reg['status'][], patch: Partial<Reg>): Reg {
  if (reg.status === to) throw new ActionError('CONFLICT', `Registration ${reg.id} is already ${to}`);
  if (!from.includes(reg.status)) throw new ActionError('INVALID_TRANSITION', `Cannot move registration ${reg.id} from ${reg.status} to ${to}`, { from: reg.status, to });
  return ctx.store.c('eventRegistrations').update(reg.id, { status: to, ...patch }).after!;
}

export default defineModule({
  id: 'M24',
  key: 'events',
  name: 'Events',
  description: 'Manage group sessions and registrations.',
  entity: 'events',
  stateMachine: { draft: ['published', 'cancelled'], published: ['cancelled', 'completed'], cancelled: [], completed: [] },
  actions: [
    createAction({
      id: 'M24.A01', name: 'Create event',
      description: 'Create a draft group event (webinar, workshop, summit) with a capacity, time window and optional host.',
      synonyms: ['set up a webinar', 'new workshop', 'schedule a group session', 'plan an event'],
      overlapGroup: 'create',
      useWhen: 'Creating a group session with many registrants. For one-to-one meetings use Create appointment.',
      needs: ['M48.A03'],
      entity: 'events',
      input: z.object({
        name: z.string().min(1).max(200),
        description: z.string().max(4000).optional(),
        location: z.string().max(300).default('Online'),
        startAt: iso, endAt: iso,
        capacity: z.number().int().positive().max(100000),
        hostId: z.string().optional().describe('users id'),
      }),
      refs: { hostId: 'users' },
      validate: (input, ctx) => {
        parseRange(input.startAt, input.endAt);
        if (input.hostId) {
          const h = ctx.store.c('users').require(input.hostId);
          if (h.status !== 'active') throw new ActionError('GUARD_FAILED', `${h.name} is ${h.status} and cannot host`);
        }
      },
      build: (input) => ({
        name: input.name, description: input.description ?? '', location: input.location, startAt: input.startAt, endAt: input.endAt,
        capacity: input.capacity, status: 'draft' as const, hostId: input.hostId ?? null,
      }),
    }),

    getAction({
      id: 'M24.A02', name: 'Get event details',
      description: 'Fetch one event by id with its time, location, capacity, host and status.',
      synonyms: ['show event', 'event info', 'open webinar'],
      overlapGroup: 'get',
      useWhen: 'You already know the event id.',
      entity: 'events',
    }),

    searchAction({
      id: 'M24.A03', name: 'Search events',
      description: 'Find events by name or location text, status, host and start-time window.',
      synonyms: ['list events', 'upcoming webinars', 'find workshops', 'what events are coming'],
      overlapGroup: 'search',
      useWhen: 'Looking for group sessions. For one-to-one meetings use Search appointments.',
      entity: 'events',
      textFields: ['name', 'location', 'description'],
      filters: {
        statuses: inList('status', z.array(z.enum(['draft', 'published', 'cancelled', 'completed']))),
        hostId: eq('hostId', z.string()),
        startFrom: gte('startAt', iso),
        startTo: lte('startAt', iso),
      },
      defaultSort: (a, b) => a.startAt.localeCompare(b.startAt) || a.id.localeCompare(b.id),
    }),

    patchAction({
      id: 'M24.A04', name: 'Update event details',
      description: 'Change the name, description, location or times of a draft or published event. Cancelled and completed events are read-only.',
      synonyms: ['edit event', 'reschedule the webinar', 'change event location', 'rename event'],
      entity: 'events',
      input: z.object({
        id: z.string(), name: z.string().min(1).max(200).optional(), description: z.string().max(4000).optional(),
        location: z.string().max(300).optional(), startAt: iso.optional(), endAt: iso.optional(),
      }),
      guard: (e, i) => {
        if (e.status === 'cancelled' || e.status === 'completed') throw new ActionError('GUARD_FAILED', `Event ${e.id} is ${e.status} and cannot be edited`);
        parseRange(i.startAt ?? e.startAt, i.endAt ?? e.endAt);
      },
      apply: (_e, i) => ({
        ...(i.name !== undefined ? { name: i.name } : {}), ...(i.description !== undefined ? { description: i.description } : {}),
        ...(i.location !== undefined ? { location: i.location } : {}), ...(i.startAt !== undefined ? { startAt: i.startAt } : {}),
        ...(i.endAt !== undefined ? { endAt: i.endAt } : {}),
      }),
    }),

    patchAction({
      id: 'M24.A05', name: 'Set event capacity',
      description: 'Change how many seats an event has. Cannot go below the seats already taken (registered + checked in). Raising capacity does not auto-promote the waitlist; use Promote waitlisted attendee.',
      synonyms: ['increase seats', 'limit attendees', 'change max attendees', 'cap the event'],
      entity: 'events',
      input: z.object({ id: z.string(), capacity: z.number().int().positive().max(100000) }),
      guard: (e, i, ctx) => {
        if (e.status === 'cancelled' || e.status === 'completed') throw new ActionError('GUARD_FAILED', `Event ${e.id} is ${e.status}`);
        const taken = seatsTaken(ctx.store, e.id);
        if (i.capacity < taken) throw new ActionError('GUARD_FAILED', `${taken} seats are already taken; capacity cannot be below that`, { taken });
      },
      apply: (_e, i) => ({ capacity: i.capacity }),
    }),

    customAction({
      id: 'M24.A06', name: 'Register attendee',
      description: 'Register a contact for a published event. If every seat is taken the registration is created with status waitlisted instead of registered. Duplicate active registrations are rejected.',
      synonyms: ['sign someone up for the event', 'RSVP a contact', 'add to the guest list', 'enrol in webinar'],
      overlapGroup: 'create',
      useWhen: 'Signing a contact up for an event. For courses use enrolment actions; for appointments use Create appointment.',
      needs: ['M01.A03', 'M24.A03'],
      kind: 'create', risk: 'write', entity: 'eventRegistrations', idempotent: true,
      input: z.object({ eventId: z.string(), contactId: z.string() }),
      output: regOut,
      handler: (input, ctx) => {
        const key = ctx.idempotencyKey;
        if (key !== undefined) {
          const existing = ctx.store.idempotency.get(key);
          const rec = existing === undefined ? undefined : ctx.store.c('eventRegistrations').get(existing);
          if (rec) return rec;
        }
        const ev = assertRef(ctx.store, 'events', input.eventId);
        assertContactUsable(ctx, input.contactId);
        assertOpenForRegistration(ctx, ev);
        assertNotAlreadyRegistered(ctx, ev.id, input.contactId);
        const full = seatsTaken(ctx.store, ev.id) >= ev.capacity;
        const reg = ctx.store.c('eventRegistrations').insert({ eventId: ev.id, contactId: input.contactId, status: full ? 'waitlisted' : 'registered', checkedInAt: null });
        if (key !== undefined) ctx.store.idempotency.set(key, reg.id);
        return reg;
      },
    }),

    customAction({
      id: 'M24.A07', name: 'Cancel attendee registration',
      description: 'Cancel a registered or waitlisted registration, found by registration id or by eventId + contactId. Checked-in registrations cannot be cancelled. The freed seat is not auto-filled; promote from the waitlist explicitly.',
      synonyms: ['unregister someone', 'remove from the event', 'drop RSVP', 'withdraw registration'],
      overlapGroup: 'cancel',
      useWhen: 'The thing to cancel is an event registration, not the event, an appointment or a subscription.',
      needs: ['M24.A03', 'M01.A03'],
      kind: 'transition', risk: 'destructive', entity: 'eventRegistrations',
      input: regRef,
      output: regOut,
      handler: (input, ctx) => moveReg(ctx, resolveReg(ctx, input), 'cancelled', ['registered', 'waitlisted'], {}),
    }),

    customAction({
      id: 'M24.A08', name: 'Add attendee to waitlist',
      description: 'Put a contact on the waitlist of a published event regardless of free seats (first come, first promoted). Use Register attendee to register normally; it waitlists automatically when full.',
      synonyms: ['waitlist this contact', 'put on the waiting list', 'hold a spot in line'],
      needs: ['M01.A03', 'M24.A03'],
      kind: 'create', risk: 'write', entity: 'eventRegistrations', idempotent: true,
      input: z.object({ eventId: z.string(), contactId: z.string() }),
      output: regOut,
      handler: (input, ctx) => {
        const key = ctx.idempotencyKey;
        if (key !== undefined) {
          const existing = ctx.store.idempotency.get(key);
          const rec = existing === undefined ? undefined : ctx.store.c('eventRegistrations').get(existing);
          if (rec) return rec;
        }
        const ev = assertRef(ctx.store, 'events', input.eventId);
        assertContactUsable(ctx, input.contactId);
        assertOpenForRegistration(ctx, ev);
        assertNotAlreadyRegistered(ctx, ev.id, input.contactId);
        const reg = ctx.store.c('eventRegistrations').insert({ eventId: ev.id, contactId: input.contactId, status: 'waitlisted', checkedInAt: null });
        if (key !== undefined) ctx.store.idempotency.set(key, reg.id);
        return reg;
      },
    }),

    customAction({
      id: 'M24.A09', name: 'Promote waitlisted attendee',
      description: 'Move a waitlisted registration (by registration id, or eventId + contactId) to registered. Only possible while the event has a free seat.',
      synonyms: ['move off the waitlist', 'confirm waitlisted guest', 'give them a seat'],
      needs: ['M24.A03', 'M01.A03'],
      kind: 'transition', risk: 'write', entity: 'eventRegistrations',
      input: regRef,
      output: regOut,
      handler: (input, ctx) => {
        const reg = resolveReg(ctx, input);
        if (reg.status !== 'waitlisted') throw new ActionError('INVALID_TRANSITION', `Registration ${reg.id} is ${reg.status}, not waitlisted`, { from: reg.status, to: 'registered' });
        const ev = assertRef(ctx.store, 'events', reg.eventId);
        assertOpenForRegistration(ctx, ev);
        const taken = seatsTaken(ctx.store, ev.id);
        if (taken >= ev.capacity) throw new ActionError('GUARD_FAILED', `Event ${ev.name} is full (${taken}/${ev.capacity}); no seat to promote into`, { taken, capacity: ev.capacity });
        return moveReg(ctx, reg, 'registered', ['waitlisted'], {});
      },
    }),

    customAction({
      id: 'M24.A10', name: 'Check in attendee',
      description: 'Mark a registered attendee (registration id, or eventId + contactId) as present and stamp the check-in time. Waitlisted or cancelled registrations cannot check in.',
      synonyms: ['mark as arrived', 'scan in guest', 'attendee is here', 'take attendance'],
      needs: ['M24.A03', 'M01.A03'],
      kind: 'transition', risk: 'write', entity: 'eventRegistrations',
      input: regRef,
      output: regOut,
      handler: (input, ctx) => {
        const reg = resolveReg(ctx, input);
        if (reg.status === 'registered') {
          const ev = assertRef(ctx.store, 'events', reg.eventId);
          if (ev.status === 'cancelled' || ev.status === 'draft') throw new ActionError('GUARD_FAILED', `Event ${ev.name} is ${ev.status}; check-in is not possible`);
        }
        return moveReg(ctx, reg, 'checked_in', ['registered'], { checkedInAt: ctx.clock.now().toISOString() });
      },
    }),
  ],
});
