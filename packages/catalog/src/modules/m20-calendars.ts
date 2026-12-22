/**
 * M20 Calendars. Catalog: "Configure calendars used for appointment booking."
 * Creating a calendar also creates its default availability record (Mon-Fri 09:00-17:00) so M22 can edit it.
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import { ENTITIES } from '@askai/store';
import {
  defineModule, searchAction, patchAction, customAction, assertRef, eq, inList, contains,
} from '../factories/index.ts';
import { insertIdem, isTimeZone, requireActiveUser, upd } from './_shared-b.ts';

const visibility = z.enum(['public', 'private']);
const tz = z.string().min(1).max(64).describe('IANA time zone, e.g. "Asia/Kolkata"');
const duration = z.number().int().min(5).max(480).describe('minutes');
const buffer = z.number().int().min(0).max(240).describe('minutes between bookings');

const assertTz = (t: string): void => { if (!isTimeZone(t)) throw new ActionError('VALIDATION', `"${t}" is not a valid IANA time zone`); };
const calOut = ENTITIES.calendars.schema;

export default defineModule({
  id: 'M20',
  key: 'calendars',
  name: 'Calendars',
  description: 'Configure calendars used for appointment booking.',
  entity: 'calendars',
  actions: [
    customAction({
      id: 'M20.A01', name: 'Create calendar',
      description: 'Create a bookable calendar with a name, time zone, optional host, default appointment duration (default 30 min), buffer (default 0) and visibility (default public). A default Mon-Fri 09:00-17:00 availability record is created with it.',
      synonyms: ['new booking calendar', 'set up a calendar', 'add a team calendar', 'create a bookable calendar'],
      overlapGroup: 'create',
      useWhen: 'Creating a calendar. To book a meeting on one use Book appointment.',
      needs: ['M48.A03'],
      entity: 'calendars',
      kind: 'create',
      risk: 'write',
      input: z.object({
        name: z.string().min(1).max(120), description: z.string().max(1000).optional(),
        timeZone: tz.optional().describe('default: the business time zone'),
        hostId: z.string().optional().describe('users id of the host'),
        durationMinutes: duration.optional(), bufferMinutes: buffer.optional(), visibility: visibility.optional(),
      }),
      output: calOut,
      handler: (i, ctx) => {
        if (i.hostId) { assertRef(ctx.store, 'users', i.hostId); requireActiveUser(ctx, i.hostId); }
        if (i.timeZone) assertTz(i.timeZone);
        const dup = ctx.store.c('calendars').find((c) => !c.archived && c.name.toLowerCase() === i.name.toLowerCase());
        if (dup[0]) throw new ActionError('CONFLICT', `An active calendar named "${dup[0].name}" already exists (${dup[0].id})`, { id: dup[0].id });
        const { record, created } = insertIdem(ctx, 'calendars', () => ({
          name: i.name, description: i.description ?? '', timeZone: i.timeZone ?? ctx.clock.timeZone, hostId: i.hostId ?? null,
          durationMinutes: i.durationMinutes ?? 30, bufferMinutes: i.bufferMinutes ?? 0, visibility: i.visibility ?? 'public', archived: false,
        }));
        if (created) {
          const day = [{ start: '09:00', end: '17:00' }];
          ctx.store.c('availability').insert({
            calendarId: record.id, weeklyHours: { mon: day, tue: day, wed: day, thu: day, fri: day, sat: [], sun: [] },
            dateOverrides: [], blocks: [], minNoticeMinutes: 60, maxHorizonDays: 60,
          });
        }
        return record;
      },
    }),

    customAction({
      id: 'M20.A02', name: 'Get calendar settings',
      description: 'Fetch a calendar\'s settings (name, time zone, host, duration, buffer, visibility) plus its availability rules (weekly hours, minimum notice, booking horizon) and the number of upcoming booked appointments.',
      synonyms: ['show calendar', 'calendar configuration', 'how is the calendar set up', 'open calendar'],
      overlapGroup: 'get',
      useWhen: 'You have a calendar id and want its configuration.',
      needs: ['M20.A03'],
      entity: 'calendars',
      risk: 'read',
      input: z.object({ id: z.string() }),
      output: calOut.extend({
        availability: z.object({ weeklyHours: ENTITIES.availability.schema.shape.weeklyHours, minNoticeMinutes: z.number(), maxHorizonDays: z.number() }).nullable(),
        upcomingBookedAppointments: z.number(),
      }),
      handler: (i, ctx) => {
        const cal = assertRef(ctx.store, 'calendars', i.id);
        const av = ctx.store.c('availability').find((a) => a.calendarId === cal.id)[0];
        const now = ctx.clock.now().getTime();
        return {
          ...cal,
          availability: av ? { weeklyHours: av.weeklyHours, minNoticeMinutes: av.minNoticeMinutes, maxHorizonDays: av.maxHorizonDays } : null,
          upcomingBookedAppointments: ctx.store.c('appointments').count((a) => a.calendarId === cal.id && a.status === 'booked' && Date.parse(a.startAt) >= now),
        };
      },
    }),

    searchAction({
      id: 'M20.A03', name: 'List calendars',
      description: 'List calendars, filtered by name text, host, visibility or time zone. Archived calendars are excluded unless includeArchived is true.',
      synonyms: ['show calendars', 'find calendars', 'which calendars exist', 'calendars for host'],
      overlapGroup: 'search',
      useWhen: 'Browsing or looking up calendars, usually to get a calendarId.',
      needs: ['M48.A03'],
      entity: 'calendars',
      textFields: ['name', 'description'],
      filters: {
        hostIds: inList('hostId', z.array(z.string())),
        visibility: eq('visibility', visibility),
        timeZone: eq('timeZone', z.string()),
        name: contains('name', z.string()),
      },
      defaultSort: (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
    }),

    patchAction({
      id: 'M20.A04', name: 'Update calendar details',
      description: 'Change a calendar\'s name and/or description. Provide at least one.',
      synonyms: ['rename calendar', 'edit calendar description', 'change calendar name'],
      overlapGroup: 'rename',
      useWhen: 'Changing the name or description of a calendar.',
      needs: ['M20.A03'],
      entity: 'calendars',
      input: z.object({ id: z.string(), name: z.string().min(1).max(120).optional(), description: z.string().max(1000).optional() }),
      guard: (c, i, ctx) => {
        if (i.name === undefined && i.description === undefined) throw new ActionError('VALIDATION', 'Provide name or description');
        if (i.name) {
          const dup = ctx.store.c('calendars').find((x) => x.id !== c.id && !x.archived && x.name.toLowerCase() === i.name!.toLowerCase());
          if (dup[0]) throw new ActionError('CONFLICT', `An active calendar named "${dup[0].name}" already exists (${dup[0].id})`);
        }
      },
      apply: (_c, i) => ({ ...(i.name !== undefined ? { name: i.name } : {}), ...(i.description !== undefined ? { description: i.description } : {}) }),
    }),

    patchAction({
      id: 'M20.A05', name: 'Set calendar timezone',
      description: 'Set the IANA time zone a calendar\'s availability and slots are expressed in. Existing appointments keep their absolute times.',
      synonyms: ['change calendar time zone', 'switch calendar to IST', 'set the timezone for bookings'],
      needs: ['M20.A03'],
      entity: 'calendars',
      input: z.object({ id: z.string(), timeZone: tz }),
      guard: (c, i) => {
        assertTz(i.timeZone);
        if (c.timeZone === i.timeZone) throw new ActionError('CONFLICT', `Calendar ${c.id} already uses ${i.timeZone}`);
      },
      apply: (_c, i) => ({ timeZone: i.timeZone }),
    }),

    patchAction({
      id: 'M20.A06', name: 'Assign calendar host',
      description: 'Set which active user hosts a calendar (the person meetings are booked with).',
      synonyms: ['change calendar host', 'who hosts this calendar', 'set the host', 'make her the host'],
      overlapGroup: 'assign_owner',
      useWhen: 'The record is a calendar: this sets its host. For tasks, leads, contacts or conversations use that module\'s assign action.',
      needs: ['M48.A03', 'M20.A03'],
      kind: 'link',
      entity: 'calendars',
      input: z.object({ id: z.string(), hostId: z.string() }),
      refs: { hostId: 'users' },
      guard: (_c, i, ctx) => { requireActiveUser(ctx, i.hostId); },
      apply: (_c, i) => ({ hostId: i.hostId }),
    }),

    patchAction({
      id: 'M20.A07', name: 'Set appointment duration',
      description: 'Set the default length in minutes (5-480) of appointments booked on a calendar. Existing appointments are unchanged.',
      synonyms: ['change meeting length', 'make appointments 45 minutes', 'default slot duration'],
      needs: ['M20.A03'],
      entity: 'calendars',
      input: z.object({ id: z.string(), durationMinutes: duration }),
      apply: (_c, i) => ({ durationMinutes: i.durationMinutes }),
    }),

    patchAction({
      id: 'M20.A08', name: 'Set booking buffer',
      description: 'Set the gap in minutes (0-240) kept free between consecutive bookings on a calendar.',
      synonyms: ['add buffer between meetings', 'padding between appointments', 'gap between bookings'],
      needs: ['M20.A03'],
      entity: 'calendars',
      input: z.object({ id: z.string(), bufferMinutes: buffer }),
      apply: (_c, i) => ({ bufferMinutes: i.bufferMinutes }),
    }),

    patchAction({
      id: 'M20.A09', name: 'Set calendar visibility',
      description: 'Make a calendar public (listed on booking pages) or private (internal only).',
      synonyms: ['make calendar private', 'hide calendar from booking page', 'publish calendar publicly'],
      needs: ['M20.A03'],
      entity: 'calendars',
      input: z.object({ id: z.string(), visibility }),
      guard: (c, i) => { if (c.visibility === i.visibility) throw new ActionError('CONFLICT', `Calendar ${c.id} is already ${i.visibility}`); },
      apply: (_c, i) => ({ visibility: i.visibility }),
    }),

    customAction({
      id: 'M20.A10', name: 'Archive calendar',
      description: 'Archive a calendar so it can no longer be booked or edited. Blocked while it has booked appointments in the future (GUARD_FAILED); cancel or move those first.',
      synonyms: ['retire calendar', 'remove calendar', 'shut down calendar', 'delete calendar'],
      overlapGroup: 'archive',
      useWhen: 'The record is a calendar. For other records use that module\'s archive action.',
      needs: ['M20.A03'],
      entity: 'calendars',
      kind: 'transition',
      risk: 'destructive',
      input: z.object({ id: z.string() }),
      output: calOut,
      handler: (i, ctx) => {
        const cal = assertRef(ctx.store, 'calendars', i.id);
        if (cal.archived) throw new ActionError('CONFLICT', `Calendar ${cal.id} is already archived`);
        const now = ctx.clock.now().getTime();
        const upcoming = ctx.store.c('appointments').find((a) => a.calendarId === cal.id && a.status === 'booked' && Date.parse(a.startAt) >= now);
        if (upcoming.length) {
          throw new ActionError('GUARD_FAILED', `Calendar ${cal.id} has ${upcoming.length} upcoming booked appointment(s); cancel or reassign them first`, { upcoming: upcoming.length });
        }
        return upd(ctx, 'calendars', cal.id, { archived: true });
      },
    }),
  ],
});
