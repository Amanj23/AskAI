/**
 * M22 Availability. Catalog: "Manage bookable time and scheduling constraints."
 * One availability record per calendar. All wall-clock hours are in the calendar's own time zone.
 */
import { z } from 'zod';
import { ActionError, toZonedIso } from '@askai/core';
import type { HandlerContext } from '@askai/core';
import { ENTITIES } from '@askai/store';
import type { EntityTypes, Store } from '@askai/store';
import { defineModule, customAction, assertRef } from '../factories/index.ts';
import {
  iso, windowSchema, assertWindows, availabilityFor, busyItems, findConflicts, parseRange, overlaps,
  localDate, zonedInstant, addDays, dayKeyOf, MIN_MS, DAY_MS, nowMs, type BusyItem, type TimeWindow,
} from './_shared-m21-30.ts';

type Avail = EntityTypes['availability'];
type Ctx = HandlerContext<Store>;

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD').refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)), 'invalid date');
const availOut = ENTITIES.availability.schema;
const DEFAULTS = { minNoticeMinutes: 60, maxHorizonDays: 60 };
const EMPTY_WEEK: Avail['weeklyHours'] = { mon: [], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] };

function requireCalendar(ctx: Ctx, calendarId: string): EntityTypes['calendars'] {
  return assertRef(ctx.store, 'calendars', calendarId);
}

function requireAvailability(ctx: Ctx, calendarId: string): Avail {
  const a = availabilityFor(ctx.store, calendarId);
  if (!a) throw new ActionError('NOT_FOUND', `Calendar ${calendarId} has no availability configured yet`, { entity: 'availability', calendarId });
  return a;
}

/** Updates the calendar's availability record, creating it with defaults when none exists yet. */
function upsert(ctx: Ctx, calendarId: string, patch: (cur: Avail | undefined) => Partial<Avail>): Avail {
  const cur = availabilityFor(ctx.store, calendarId);
  if (cur) return ctx.store.c('availability').update(cur.id, patch(cur)).after!;
  return ctx.store.c('availability').insert({
    calendarId, weeklyHours: EMPTY_WEEK, dateOverrides: [], blocks: [], ...DEFAULTS, ...patch(undefined),
  });
}

const weekInput = z.object({
  mon: z.array(windowSchema).optional(), tue: z.array(windowSchema).optional(), wed: z.array(windowSchema).optional(),
  thu: z.array(windowSchema).optional(), fri: z.array(windowSchema).optional(), sat: z.array(windowSchema).optional(),
  sun: z.array(windowSchema).optional(),
}).describe('days to set; an empty array makes the day unavailable; omitted days keep their current hours');

/** Windows that apply on a local date: a date override wins over the weekly pattern. */
function windowsFor(av: Avail, date: string): TimeWindow[] {
  const override = av.dateOverrides.find((o) => o.date === date);
  return override ? override.windows : av.weeklyHours[dayKeyOf(date)];
}

export interface Slot { startAt: string; endAt: string }

/**
 * Slot generation. Rules (documented in the action description):
 *  - candidate starts step through each window from its start in increments of duration + buffer;
 *  - the whole slot must fit inside a window (weekly hours, or the date override for that date);
 *  - start >= now + minNotice and start <= now + maxHorizonDays;
 *  - a slot is dropped when it, widened by the buffer on each side, overlaps a booked appointment of the host
 *    (or of the calendar when it has no host), or when it overlaps a blocked time range.
 */
export function computeSlots(
  store: Store, cal: EntityTypes['calendars'], av: Avail, opts: { fromDate: string; toDate: string; nowMs: number; durationMinutes?: number | undefined },
): Slot[] {
  const tz = cal.timeZone;
  const duration = opts.durationMinutes ?? cal.durationMinutes;
  const step = duration + cal.bufferMinutes;
  const earliest = opts.nowMs + av.minNoticeMinutes * MIN_MS;
  const latest = opts.nowMs + av.maxHorizonDays * DAY_MS;
  const busy = busyItems(store, { calendarId: cal.id, hostId: cal.hostId });
  const bufMs = cal.bufferMinutes * MIN_MS;
  const busyRanges = busy.map((b) => {
    const pad = b.type === 'appointment' ? bufMs : 0;
    return { start: Date.parse(b.startAt) - pad, end: Date.parse(b.endAt) + pad };
  });
  const slots: Slot[] = [];
  for (let date = opts.fromDate; date <= opts.toDate; date = addDays(date, 1)) {
    for (const w of [...windowsFor(av, date)].sort((a, b) => a.start.localeCompare(b.start))) {
      const winEnd = zonedInstant(date, w.end, tz);
      for (let s = zonedInstant(date, w.start, tz); s + duration * MIN_MS <= winEnd; s += step * MIN_MS) {
        const e = s + duration * MIN_MS;
        if (s < earliest || s > latest) continue;
        if (busyRanges.some((r) => overlaps({ start: s, end: e }, r))) continue;
        slots.push({ startAt: toZonedIso(new Date(s), tz), endAt: toZonedIso(new Date(e), tz) });
      }
    }
  }
  return slots;
}

export default defineModule({
  id: 'M22',
  key: 'availability',
  name: 'Availability',
  description: 'Manage bookable time and scheduling constraints.',
  entity: 'availability',
  actions: [
    customAction({
      id: 'M22.A01', name: 'Set weekly working hours',
      description: 'Set the recurring weekly bookable hours of a calendar (per weekday, in the calendar time zone). Days not mentioned keep their hours; an empty list closes the day. Creates the availability record if the calendar has none.',
      synonyms: ['set opening hours', 'change working hours', 'define when I am available', 'set business hours'],
      needs: ['M20.A03'],
      kind: 'patch', risk: 'write', entity: 'availability',
      input: z.object({ calendarId: z.string().describe('calendars id'), weeklyHours: weekInput }),
      output: availOut,
      handler: (input, ctx) => {
        requireCalendar(ctx, input.calendarId);
        for (const [day, windows] of Object.entries(input.weeklyHours)) if (windows) assertWindows(windows, day);
        return upsert(ctx, input.calendarId, (cur) => ({ weeklyHours: { ...(cur?.weeklyHours ?? EMPTY_WEEK), ...stripUndefined(input.weeklyHours) } }));
      },
    }),

    customAction({
      id: 'M22.A02', name: 'Get weekly working hours',
      description: 'Read a calendar\'s weekly hours together with its date overrides, blocks, minimum notice and booking horizon.',
      synonyms: ['show working hours', 'when am I available', 'what are the opening hours', 'view availability'],
      needs: ['M20.A03'],
      kind: 'get', risk: 'read', entity: 'availability',
      input: z.object({ calendarId: z.string().describe('calendars id') }),
      output: availOut,
      handler: (input, ctx) => {
        requireCalendar(ctx, input.calendarId);
        return requireAvailability(ctx, input.calendarId);
      },
    }),

    customAction({
      id: 'M22.A03', name: 'Add date-specific availability',
      description: 'Override the hours for one calendar date (e.g. extra Saturday hours, or an empty list for a day off). Replaces any existing override for that date.',
      synonyms: ['special hours on a date', 'open on a holiday', 'mark a day off', 'one-off availability'],
      needs: ['M20.A03'],
      kind: 'patch', risk: 'write', entity: 'availability',
      input: z.object({ calendarId: z.string(), date: dateStr, windows: z.array(windowSchema).max(10).describe('empty = closed all day') }),
      output: availOut,
      handler: (input, ctx) => {
        requireCalendar(ctx, input.calendarId);
        assertWindows(input.windows, input.date);
        return upsert(ctx, input.calendarId, (cur) => ({
          dateOverrides: [...(cur?.dateOverrides ?? []).filter((o) => o.date !== input.date), { date: input.date, windows: input.windows }].sort((a, b) => a.date.localeCompare(b.date)),
        }));
      },
    }),

    customAction({
      id: 'M22.A04', name: 'Remove date-specific availability',
      description: 'Delete the override for a date so the normal weekly hours apply again.',
      synonyms: ['clear the override', 'undo special hours', 'remove day off', 'back to normal hours'],
      kind: 'unlink', risk: 'destructive', entity: 'availability',
      input: z.object({ calendarId: z.string(), date: dateStr }),
      output: availOut,
      handler: (input, ctx) => {
        requireCalendar(ctx, input.calendarId);
        const av = requireAvailability(ctx, input.calendarId);
        if (!av.dateOverrides.some((o) => o.date === input.date)) throw new ActionError('NOT_FOUND', `No date override for ${input.date}`, { date: input.date });
        return ctx.store.c('availability').update(av.id, { dateOverrides: av.dateOverrides.filter((o) => o.date !== input.date) }).after!;
      },
    }),

    customAction({
      id: 'M22.A05', name: 'Block time range',
      description: 'Block a time range (holiday, meeting, lunch) so nothing can be booked in it. Existing booked appointments are not touched; any that overlap the block are reported in affectedAppointmentIds.',
      synonyms: ['block off time', 'mark me busy', 'hold this time', 'reserve a gap'],
      needs: ['M20.A03'],
      kind: 'patch', risk: 'write', entity: 'availability',
      input: z.object({ calendarId: z.string(), startAt: iso, endAt: iso, reason: z.string().min(1).max(200).default('Blocked') }),
      output: availOut.extend({
        block: ENTITIES.availability.schema.shape.blocks.element,
        affectedAppointmentIds: z.array(z.string()),
      }),
      handler: (input, ctx) => {
        const cal = requireCalendar(ctx, input.calendarId);
        const range = parseRange(input.startAt, input.endAt);
        const cur = availabilityFor(ctx.store, cal.id);
        const dup = cur?.blocks.find((b) => overlaps(range, { start: Date.parse(b.startAt), end: Date.parse(b.endAt) }));
        if (dup) throw new ActionError('CONFLICT', `Overlaps the existing block ${dup.id} (${dup.startAt} to ${dup.endAt})`, { blockId: dup.id });
        const affected = findConflicts(ctx.store, { calendarId: cal.id, hostId: cal.hostId, range }).filter((b) => b.type === 'appointment').map((b) => b.id);
        let n = (cur?.blocks.length ?? 0) + 1;
        const ids = new Set((cur?.blocks ?? []).map((b) => b.id));
        while (ids.has(`blk_${n}`)) n += 1;
        const block = { id: `blk_${n}`, startAt: new Date(range.start).toISOString(), endAt: new Date(range.end).toISOString(), reason: input.reason };
        const rec = upsert(ctx, cal.id, (c) => ({ blocks: [...(c?.blocks ?? []), block] }));
        return { ...rec, block, affectedAppointmentIds: affected };
      },
    }),

    customAction({
      id: 'M22.A06', name: 'Remove time block',
      description: 'Delete a blocked time range from a calendar so the time becomes bookable again.',
      synonyms: ['unblock time', 'free up the slot', 'delete the block', 'release held time'],
      kind: 'unlink', risk: 'destructive', entity: 'availability',
      input: z.object({ calendarId: z.string(), blockId: z.string() }),
      output: availOut,
      handler: (input, ctx) => {
        requireCalendar(ctx, input.calendarId);
        const av = requireAvailability(ctx, input.calendarId);
        if (!av.blocks.some((b) => b.id === input.blockId)) throw new ActionError('NOT_FOUND', `Block ${input.blockId} not found on calendar ${input.calendarId}`, { blockId: input.blockId });
        return ctx.store.c('availability').update(av.id, { blocks: av.blocks.filter((b) => b.id !== input.blockId) }).after!;
      },
    }),

    customAction({
      id: 'M22.A07', name: 'Set minimum booking notice',
      description: 'Set how many minutes in advance a slot must be booked (slots sooner than now + notice are not offered).',
      synonyms: ['require advance notice', 'no last-minute bookings', 'lead time for bookings'],
      kind: 'patch', risk: 'write', entity: 'availability',
      input: z.object({ calendarId: z.string(), minNoticeMinutes: z.number().int().min(0).max(60 * 24 * 90) }),
      output: availOut,
      handler: (input, ctx) => {
        requireCalendar(ctx, input.calendarId);
        return upsert(ctx, input.calendarId, () => ({ minNoticeMinutes: input.minNoticeMinutes }));
      },
    }),

    customAction({
      id: 'M22.A08', name: 'Set maximum booking horizon',
      description: 'Set how many days ahead bookings are allowed (slots later than now + horizon are not offered).',
      synonyms: ['limit how far ahead people can book', 'booking window in days', 'cap advance booking'],
      kind: 'patch', risk: 'write', entity: 'availability',
      input: z.object({ calendarId: z.string(), maxHorizonDays: z.number().int().min(1).max(730) }),
      output: availOut,
      handler: (input, ctx) => {
        requireCalendar(ctx, input.calendarId);
        return upsert(ctx, input.calendarId, () => ({ maxHorizonDays: input.maxHorizonDays }));
      },
    }),

    customAction({
      id: 'M22.A09', name: 'Find available slots',
      description: 'List bookable start times for a calendar between two local dates (default: today for 14 days). Honours weekly hours, date overrides, blocks, minimum notice, maximum horizon, the host\'s booked appointments (with the calendar buffer around them) and the calendar duration, all in the calendar time zone. Slot starts step by duration + buffer from each window start.',
      synonyms: ['when can they meet', 'open slots', 'free times', 'what times are free', 'next available time'],
      needs: ['M20.A03'],
      kind: 'search', risk: 'read', entity: 'availability',
      input: z.object({
        calendarId: z.string().describe('calendars id'),
        fromDate: dateStr.optional().describe('first local date, default today in the calendar time zone'),
        toDate: dateStr.optional().describe('last local date (inclusive), default fromDate + 13 days'),
        durationMinutes: z.number().int().min(5).max(480).optional().describe('override the calendar appointment duration'),
        limit: z.number().int().min(1).max(500).default(100),
      }),
      output: z.object({ calendarId: z.string(), timeZone: z.string(), durationMinutes: z.number(), bufferMinutes: z.number(), items: z.array(z.object({ startAt: z.string(), endAt: z.string() })), total: z.number() }),
      handler: (input, ctx) => {
        const cal = requireCalendar(ctx, input.calendarId);
        if (cal.archived) throw new ActionError('GUARD_FAILED', `Calendar ${cal.name} is archived`);
        const av = requireAvailability(ctx, cal.id);
        const now = nowMs(ctx);
        const fromDate = input.fromDate ?? localDate(now, cal.timeZone);
        const toDate = input.toDate ?? addDays(fromDate, 13);
        if (toDate < fromDate) throw new ActionError('VALIDATION', 'toDate must not be before fromDate');
        if (Date.parse(`${toDate}T00:00:00Z`) - Date.parse(`${fromDate}T00:00:00Z`) > 62 * DAY_MS) throw new ActionError('VALIDATION', 'Date range is limited to 62 days');
        const all = computeSlots(ctx.store, cal, av, { fromDate, toDate, nowMs: now, durationMinutes: input.durationMinutes });
        return {
          calendarId: cal.id, timeZone: cal.timeZone, durationMinutes: input.durationMinutes ?? cal.durationMinutes, bufferMinutes: cal.bufferMinutes,
          items: all.slice(0, input.limit), total: all.length,
        };
      },
    }),

    customAction({
      id: 'M22.A10', name: 'Check scheduling conflicts',
      description: 'Report what overlaps a proposed time range: booked appointments of the host and blocked time ranges, plus whether the range fits inside working hours. Pass a calendar (host taken from it) and/or a host.',
      synonyms: ['is this time free', 'will this clash', 'double booking check', 'any overlaps'],
      needs: ['M20.A03', 'M48.A03'],
      kind: 'custom', risk: 'read', entity: 'availability',
      input: z.object({
        calendarId: z.string().optional().describe('calendars id'),
        hostId: z.string().optional().describe('users id; defaults to the calendar host'),
        startAt: iso, endAt: iso,
        excludeAppointmentId: z.string().optional().describe('ignore this appointment (when checking a reschedule)'),
      }),
      output: z.object({
        hasConflicts: z.boolean(),
        conflicts: z.array(z.object({ type: z.enum(['appointment', 'block']), id: z.string(), startAt: z.string(), endAt: z.string(), label: z.string(), calendarId: z.string() })),
        withinWorkingHours: z.boolean().nullable(),
      }),
      handler: (input, ctx) => {
        if (!input.calendarId && !input.hostId) throw new ActionError('VALIDATION', 'Pass calendarId or hostId');
        const cal = input.calendarId ? requireCalendar(ctx, input.calendarId) : undefined;
        if (input.hostId) assertRef(ctx.store, 'users', input.hostId);
        const range = parseRange(input.startAt, input.endAt);
        const hostId = input.hostId ?? cal?.hostId ?? null;
        let conflicts: BusyItem[];
        if (cal) {
          conflicts = findConflicts(ctx.store, { calendarId: cal.id, hostId, range, excludeAppointmentId: input.excludeAppointmentId });
        } else {
          conflicts = ctx.store.c('calendars').all().flatMap((c) => findConflicts(ctx.store, { calendarId: c.id, hostId, range, excludeAppointmentId: input.excludeAppointmentId }))
            .filter((b, i, arr) => arr.findIndex((x) => x.type === b.type && x.id === b.id) === i);
        }
        let within: boolean | null = null;
        const av = cal ? availabilityFor(ctx.store, cal.id) : undefined;
        if (cal && av) {
          const date = localDate(range.start, cal.timeZone);
          within = windowsFor(av, date).some((w) => zonedInstant(date, w.start, cal.timeZone) <= range.start && range.end <= zonedInstant(date, w.end, cal.timeZone));
        }
        return { hasConflicts: conflicts.length > 0, conflicts, withinWorkingHours: within };
      },
    }),
  ],
});

function stripUndefined<T extends Record<string, unknown>>(o: T): { [K in keyof T]-?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as { [K in keyof T]-?: Exclude<T[K], undefined> };
}
