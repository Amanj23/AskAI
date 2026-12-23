/**
 * M21 Appointments. Catalog: "Manage booked meetings and their outcomes."
 * Business rules: a host cannot be double-booked and cannot be booked over availability blocks (CONFLICT);
 * only booked appointments can be rescheduled, cancelled or reassigned; no-show / completed only once the start time has passed.
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import { ENTITIES } from '@askai/store';
import {
  defineModule, getAction, searchAction, createAction, patchAction, transitionAction, customAction,
  inList, eq, gte, lte, derived,
} from '../factories/index.ts';
import { iso, findConflicts, throwIfConflict, parseRange, MIN_MS, nowMs } from './_shared-m21-30.ts';

const statusEnum = z.enum(['booked', 'cancelled', 'completed', 'no_show']);

export default defineModule({
  id: 'M21',
  key: 'appointments',
  name: 'Appointments',
  description: 'Manage booked meetings and their outcomes.',
  entity: 'appointments',
  stateMachine: { booked: ['cancelled', 'completed', 'no_show'], cancelled: [], completed: [], no_show: [] },
  actions: [
    createAction({
      id: 'M21.A01', name: 'Create appointment',
      description: 'Book a meeting for a contact on a calendar. The host defaults to the calendar host and the end to start plus the calendar duration. Fails with CONFLICT if the host already has a booked appointment or a blocked time range overlapping the slot.',
      synonyms: ['book a meeting', 'schedule a call with', 'set up an appointment', 'book a slot'],
      needs: ['M01.A03', 'M20.A03', 'M22.A09'],
      overlapGroup: 'create',
      useWhen: 'Booking a one-to-one meeting on a calendar. For group sessions with many attendees use Create event.',
      entity: 'appointments',
      input: z.object({
        calendarId: z.string().describe('calendars id'),
        contactId: z.string().describe('contacts id'),
        startAt: iso,
        endAt: iso.optional().describe('defaults to start + calendar duration'),
        hostId: z.string().optional().describe('users id; defaults to the calendar host'),
        title: z.string().min(1).max(200).optional().describe('defaults to the calendar name'),
      }),
      refs: { calendarId: 'calendars', contactId: 'contacts', hostId: 'users' },
      validate: (input, ctx) => {
        const cal = ctx.store.c('calendars').require(input.calendarId);
        if (cal.archived) throw new ActionError('GUARD_FAILED', `Calendar ${cal.name} is archived`);
        const contact = ctx.store.c('contacts').require(input.contactId);
        if (contact.archived) throw new ActionError('GUARD_FAILED', `Contact ${contact.id} is archived`);
        const start = Date.parse(input.startAt);
        if (Number.isNaN(start)) throw new ActionError('VALIDATION', 'Invalid startAt');
        const end = input.endAt ? Date.parse(input.endAt) : start + cal.durationMinutes * MIN_MS;
        const range = parseRange(input.startAt, new Date(end).toISOString());
        if (range.start < nowMs(ctx)) throw new ActionError('VALIDATION', 'Appointments cannot start in the past');
        const hostId = input.hostId ?? cal.hostId;
        if (hostId) {
          const host = ctx.store.c('users').require(hostId);
          if (host.status !== 'active') throw new ActionError('GUARD_FAILED', `${host.name} is ${host.status} and cannot host`);
        }
        throwIfConflict(findConflicts(ctx.store, { calendarId: cal.id, hostId: hostId ?? null, range }));
      },
      build: (input, ctx) => {
        const cal = ctx.store.c('calendars').require(input.calendarId);
        const start = Date.parse(input.startAt);
        const end = input.endAt ? Date.parse(input.endAt) : start + cal.durationMinutes * MIN_MS;
        return {
          calendarId: cal.id,
          contactId: input.contactId,
          hostId: input.hostId ?? cal.hostId,
          title: input.title ?? cal.name,
          startAt: new Date(start).toISOString(),
          endAt: new Date(end).toISOString(),
          status: 'booked' as const,
          attendees: [{ contactId: input.contactId, noShow: false }],
          cancelledReason: null,
        };
      },
    }),

    getAction({
      id: 'M21.A02', name: 'Get appointment details',
      description: 'Fetch one appointment by id with its time, host, attendees and status.',
      synonyms: ['show appointment', 'meeting details', 'open booking'],
      overlapGroup: 'get',
      useWhen: 'You already know the appointment id.',
      entity: 'appointments',
    }),

    searchAction({
      id: 'M21.A03', name: 'Search appointments',
      description: 'Find appointments by contact (primary contact or any attendee), status, host, calendar and start-time window.',
      synonyms: ['list meetings', 'upcoming appointments', 'who is booked', 'find bookings'],
      overlapGroup: 'search',
      useWhen: 'Looking for calendar meetings. For to-dos use Search tasks; for group sessions use Search events.',
      needs: ['M01.A03', 'M48.A03', 'M20.A03'],
      entity: 'appointments',
      textFields: ['title'],
      filters: {
        contactIds: derived(z.array(z.string()), (rec, ids) => {
          const attendees = (rec.attendees as { contactId: string }[] | undefined) ?? [];
          return ids.includes(rec.contactId as string) || attendees.some((a) => ids.includes(a.contactId));
        }),
        statuses: inList('status', z.array(statusEnum)),
        hostId: eq('hostId', z.string()),
        calendarId: eq('calendarId', z.string()),
        startFrom: gte('startAt', iso),
        startTo: lte('startAt', iso),
      },
      defaultSort: (a, b) => a.startAt.localeCompare(b.startAt) || a.id.localeCompare(b.id),
    }),

    customAction({
      id: 'M21.A04', name: 'Reschedule appointment',
      description: 'Move a booked appointment to a new start time, keeping its length unless a new end is given. Fails with CONFLICT if the host is busy or the time is blocked; only booked appointments can be moved.',
      synonyms: ['move the meeting', 'change appointment time', 'push the call to', 'rebook'],
      kind: 'patch',
      risk: 'write',
      entity: 'appointments',
      input: z.object({ id: z.string(), startAt: iso, endAt: iso.optional() }),
      output: ENTITIES.appointments.schema,
      handler: (input, ctx) => {
        const appt = ctx.store.c('appointments').require(input.id);
        if (appt.status !== 'booked') throw new ActionError('GUARD_FAILED', `Appointment ${appt.id} is ${appt.status}; only booked appointments can be rescheduled`);
        const start = Date.parse(input.startAt);
        if (Number.isNaN(start)) throw new ActionError('VALIDATION', 'Invalid startAt');
        const end = input.endAt ? Date.parse(input.endAt) : start + (Date.parse(appt.endAt) - Date.parse(appt.startAt));
        const range = parseRange(input.startAt, new Date(end).toISOString());
        if (range.start < nowMs(ctx)) throw new ActionError('VALIDATION', 'Appointments cannot be moved into the past');
        throwIfConflict(findConflicts(ctx.store, { calendarId: appt.calendarId, hostId: appt.hostId, range, excludeAppointmentId: appt.id }));
        return ctx.store.c('appointments').update(appt.id, { startAt: new Date(range.start).toISOString(), endAt: new Date(range.end).toISOString() }).after!;
      },
    }),

    transitionAction({
      id: 'M21.A05', name: 'Cancel appointment',
      description: 'Cancel a booked appointment, optionally recording a reason. Completed, no-show and already cancelled appointments cannot be cancelled.',
      synonyms: ['call off the meeting', 'drop the booking', 'cancel the call'],
      overlapGroup: 'cancel',
      useWhen: 'The thing to cancel is a calendar appointment, not a task, event registration, subscription or payment request.',
      entity: 'appointments', to: 'cancelled', from: ['booked'], risk: 'destructive',
      input: z.object({ id: z.string(), reason: z.string().max(500).optional() }),
      extra: (_a, input) => ({ cancelledReason: input.reason ?? 'Cancelled' }),
    }),

    patchAction({
      id: 'M21.A06', name: 'Assign appointment host',
      description: 'Change which active user hosts a booked appointment. Fails with CONFLICT if the new host is busy or blocked at that time.',
      synonyms: ['change the host', 'reassign the meeting', 'who takes this call', 'hand over appointment'],
      overlapGroup: 'assign_owner',
      useWhen: 'The record is an appointment. For leads, tasks, tickets or conversations use that module\'s assign action.',
      needs: ['M48.A03', 'M49.A09'],
      kind: 'link',
      entity: 'appointments',
      input: z.object({ id: z.string(), hostId: z.string().describe('users id') }),
      refs: { hostId: 'users' },
      guard: (a, i, ctx) => {
        if (a.status !== 'booked') throw new ActionError('GUARD_FAILED', `Appointment ${a.id} is ${a.status}; only booked appointments can change host`);
        const host = ctx.store.c('users').require(i.hostId);
        if (host.status !== 'active') throw new ActionError('GUARD_FAILED', `${host.name} is ${host.status} and cannot host`);
        throwIfConflict(findConflicts(ctx.store, {
          calendarId: a.calendarId, hostId: i.hostId, range: { start: Date.parse(a.startAt), end: Date.parse(a.endAt) }, excludeAppointmentId: a.id,
        }));
      },
      apply: (_a, i) => ({ hostId: i.hostId }),
    }),

    patchAction({
      id: 'M21.A07', name: 'Add appointment attendee',
      description: 'Add another contact as an attendee of a booked appointment.',
      synonyms: ['invite someone to the meeting', 'add a guest', 'include another contact'],
      kind: 'link',
      entity: 'appointments',
      input: z.object({ id: z.string(), contactId: z.string().describe('contacts id') }),
      refs: { contactId: 'contacts' },
      guard: (a, i) => {
        if (a.status !== 'booked') throw new ActionError('GUARD_FAILED', `Appointment ${a.id} is ${a.status}; attendees can only be added to booked appointments`);
        if (a.attendees.some((x) => x.contactId === i.contactId)) throw new ActionError('CONFLICT', `Contact ${i.contactId} is already an attendee`);
      },
      apply: (a, i) => ({ attendees: [...a.attendees, { contactId: i.contactId, noShow: false }] }),
    }),

    patchAction({
      id: 'M21.A08', name: 'Remove appointment attendee',
      description: 'Remove an attendee from a booked appointment. The primary contact of the appointment cannot be removed; cancel the appointment instead.',
      synonyms: ['take someone off the meeting', 'uninvite guest', 'drop attendee'],
      kind: 'unlink',
      risk: 'destructive',
      entity: 'appointments',
      input: z.object({ id: z.string(), contactId: z.string().describe('contacts id of the attendee to remove') }),
      guard: (a, i) => {
        if (a.status !== 'booked') throw new ActionError('GUARD_FAILED', `Appointment ${a.id} is ${a.status}; only booked appointments can change attendees`);
        if (!a.attendees.some((x) => x.contactId === i.contactId)) throw new ActionError('NOT_FOUND', `Contact ${i.contactId} is not an attendee of ${a.id}`);
        if (a.contactId === i.contactId) throw new ActionError('GUARD_FAILED', 'The primary contact cannot be removed; cancel the appointment instead');
      },
      apply: (a, i) => ({ attendees: a.attendees.filter((x) => x.contactId !== i.contactId) }),
    }),

    customAction({
      id: 'M21.A09', name: 'Mark attendee no-show',
      description: 'Flag an attendee (default: the primary contact) as a no-show on a booked appointment whose start time has passed. When every attendee is a no-show the appointment itself becomes no_show.',
      synonyms: ['they did not show up', 'missed the meeting', 'flag no show', 'customer no-show'],
      kind: 'transition',
      risk: 'write',
      entity: 'appointments',
      input: z.object({ id: z.string(), contactId: z.string().optional().describe('attendee contacts id; defaults to the primary contact') }),
      output: ENTITIES.appointments.schema,
      handler: (input, ctx) => {
        const appt = ctx.store.c('appointments').require(input.id);
        if (appt.status !== 'booked') throw new ActionError('INVALID_TRANSITION', `Cannot mark a no-show on a ${appt.status} appointment`, { from: appt.status, to: 'no_show' });
        if (nowMs(ctx) < Date.parse(appt.startAt)) throw new ActionError('GUARD_FAILED', `Appointment ${appt.id} has not started yet (${appt.startAt})`);
        const target = input.contactId ?? appt.contactId;
        const att = appt.attendees.find((a) => a.contactId === target);
        if (!att) throw new ActionError('NOT_FOUND', `Contact ${target} is not an attendee of ${appt.id}`);
        if (att.noShow) throw new ActionError('CONFLICT', `Contact ${target} is already marked as a no-show`);
        const attendees = appt.attendees.map((a) => (a.contactId === target ? { ...a, noShow: true } : a));
        const all = attendees.every((a) => a.noShow);
        return ctx.store.c('appointments').update(appt.id, { attendees, ...(all ? { status: 'no_show' as const } : {}) }).after!;
      },
    }),

    transitionAction({
      id: 'M21.A10', name: 'Mark appointment completed',
      description: 'Mark a booked appointment as completed. Only possible once its start time has passed.',
      synonyms: ['meeting done', 'mark as held', 'close out the appointment', 'it took place'],
      entity: 'appointments', to: 'completed', from: ['booked'],
      guard: (a, _i, ctx) => {
        if (nowMs(ctx) < Date.parse(a.startAt)) throw new ActionError('GUARD_FAILED', `Appointment ${a.id} has not started yet (${a.startAt})`);
      },
    }),
  ],
});
