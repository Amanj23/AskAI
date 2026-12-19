import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';
import mod from './m22-availability.ts';
import appts from './m21-appointments.ts';

let store: Store;
let ctx: HandlerContext<Store>;
let hostId: string;
let calId: string;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any
const book = async (startAt: string, contactId = 'con_0001'): Promise<any> => { // eslint-disable-line @typescript-eslint/no-explicit-any
  const a = appts.actions.find((x) => x.id === 'M21.A01')!;
  return a.handler(a.input.parse({ calendarId: calId, contactId, startAt }), ctx);
};
const advance = (ms: number): void => (store.clock as unknown as { advance(ms: number): void }).advance(ms);
const starts = (r: { items: { startAt: string }[] }): string[] => r.items.map((s) => s.startAt.slice(11, 16));
const DAY = { start: '09:00', end: '12:00' };
// Clock: Thu 2026-12-17 10:00 IST. Monday 2026-12-21 is the first Monday ahead.
const MON = '2026-12-21';
const IST = (date: string, hhmm: string): string => new Date(Date.parse(`${date}T${hhmm}:00+05:30`)).toISOString();

beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
  hostId = store.c('users').insert({ name: 'Slot Host', email: 'slot@acme-demo.test', role: 'sales_rep', status: 'active', lastLoginAt: null }).id;
  calId = store.c('calendars').insert({
    name: 'Slots', description: '', timeZone: 'Asia/Kolkata', hostId, durationMinutes: 30, bufferMinutes: 0, visibility: 'public', archived: false,
  }).id;
  store.c('availability').insert({
    calendarId: calId, weeklyHours: { mon: [DAY], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] }, dateOverrides: [], blocks: [], minNoticeMinutes: 0, maxHorizonDays: 60,
  });
});

describe('M22 Availability', () => {
  it('has the 10 catalog actions with exact names; reads are read, removals destructive', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Set weekly working hours', 'Get weekly working hours', 'Add date-specific availability', 'Remove date-specific availability', 'Block time range',
      'Remove time block', 'Set minimum booking notice', 'Set maximum booking horizon', 'Find available slots', 'Check scheduling conflicts',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M22.A02': 'read', 'M22.A09': 'read', 'M22.A10': 'read', 'M22.A04': 'destructive', 'M22.A06': 'destructive', 'M22.A01': 'write' });
  });

  it('weekly hours: updates only the days given, validates windows, creates a record when none exists', async () => {
    const r = await run('M22.A01', { calendarId: calId, weeklyHours: { tue: [{ start: '10:00', end: '14:00' }] } });
    expect(r.weeklyHours.tue).toEqual([{ start: '10:00', end: '14:00' }]);
    expect(r.weeklyHours.mon).toEqual([DAY]);
    await expect(run('M22.A01', { calendarId: calId, weeklyHours: { wed: [{ start: '12:00', end: '10:00' }] } })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M22.A01', { calendarId: calId, weeklyHours: { wed: [{ start: '09:00', end: '12:00' }, { start: '11:00', end: '13:00' }] } })).rejects.toMatchObject({ code: 'VALIDATION' });
    const fresh = store.c('calendars').insert({ name: 'New', description: '', timeZone: 'UTC', hostId: null, durationMinutes: 30, bufferMinutes: 0, visibility: 'public', archived: false });
    await expect(run('M22.A02', { calendarId: fresh.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const created = await run('M22.A01', { calendarId: fresh.id, weeklyHours: { mon: [DAY] } });
    expect(created).toMatchObject({ calendarId: fresh.id, minNoticeMinutes: 60, maxHorizonDays: 60 });
    expect((await run('M22.A02', { calendarId: fresh.id })).id).toBe(created.id);
  });

  it('date overrides: add replaces the same date, remove needs an existing one', async () => {
    await run('M22.A03', { calendarId: calId, date: '2026-12-28', windows: [{ start: '09:00', end: '10:00' }] });
    const r = await run('M22.A03', { calendarId: calId, date: '2026-12-28', windows: [] });
    expect(r.dateOverrides).toEqual([{ date: '2026-12-28', windows: [] }]);
    expect((await run('M22.A04', { calendarId: calId, date: '2026-12-28' })).dateOverrides).toEqual([]);
    await expect(run('M22.A04', { calendarId: calId, date: '2026-12-28' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('blocks: add generates ids, rejects overlap with another block, reports affected appointments, remove frees the time', async () => {
    const b = await run('M22.A05', { calendarId: calId, startAt: IST(MON, '10:00'), endAt: IST(MON, '10:30'), reason: 'Dentist' });
    expect(b.block).toMatchObject({ id: 'blk_1', reason: 'Dentist' });
    await expect(run('M22.A05', { calendarId: calId, startAt: IST(MON, '10:15'), endAt: IST(MON, '11:00') })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M22.A05', { calendarId: calId, startAt: IST(MON, '11:00'), endAt: IST(MON, '10:00') })).rejects.toMatchObject({ code: 'VALIDATION' });
    const appt = await book(IST(MON, '11:00'));
    const b2 = await run('M22.A05', { calendarId: calId, startAt: IST(MON, '10:45'), endAt: IST(MON, '11:15') });
    expect(b2.block.id).toBe('blk_2');
    expect(b2.affectedAppointmentIds).toEqual([appt.id]);
    expect((await run('M22.A06', { calendarId: calId, blockId: 'blk_1' })).blocks.map((x: { id: string }) => x.id)).toEqual(['blk_2']);
    await expect(run('M22.A06', { calendarId: calId, blockId: 'blk_1' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('min notice and horizon: validated and persisted', async () => {
    expect((await run('M22.A07', { calendarId: calId, minNoticeMinutes: 180 })).minNoticeMinutes).toBe(180);
    expect((await run('M22.A08', { calendarId: calId, maxHorizonDays: 14 })).maxHorizonDays).toBe(14);
    expect(() => act('M22.A08').input.parse({ calendarId: calId, maxHorizonDays: 0 })).toThrow();
    expect(() => act('M22.A07').input.parse({ calendarId: calId, minNoticeMinutes: -5 })).toThrow();
  });

  describe('Find available slots', () => {
    const find = (extra: object = {}): Promise<any> => run('M22.A09', { calendarId: calId, fromDate: MON, toDate: MON, ...extra }); // eslint-disable-line @typescript-eslint/no-explicit-any

    it('generates slots from weekly hours in the calendar time zone, duration-sized, ending inside the window', async () => {
      const r = await find();
      expect(starts(r)).toEqual(['09:00', '09:30', '10:00', '10:30', '11:00', '11:30']);
      expect(r.items[0]).toEqual({ startAt: '2026-12-21T09:00:00.000+05:30', endAt: '2026-12-21T09:30:00.000+05:30' });
      expect(r.items.at(-1).endAt).toBe('2026-12-21T12:00:00.000+05:30');
      expect(r.total).toBe(6);
      expect((await find({ durationMinutes: 45 })).items.map((s: { startAt: string }) => s.startAt.slice(11, 16))).toEqual(['09:00', '09:45', '10:30', '11:15']);
    });

    it('uses the calendar time zone, not the business zone', async () => {
      store.c('calendars').update(calId, { timeZone: 'America/New_York' });
      const r = await find();
      expect(r.items[0].startAt).toBe('2026-12-21T09:00:00.000-05:00');
      expect(r.timeZone).toBe('America/New_York');
    });

    it('buffer widens the step and keeps a gap around booked appointments', async () => {
      store.c('calendars').update(calId, { bufferMinutes: 10 });
      expect(starts(await find())).toEqual(['09:00', '09:40', '10:20', '11:00']);
      await book(IST(MON, '09:40'));
      // booked 09:40-10:10 padded by the 10 min buffer is 09:30-10:20: the 09:00 slot ends exactly at 09:30 and stays, 10:20 starts exactly at its end
      expect(starts(await find())).toEqual(['09:00', '10:20', '11:00']);
      await book(IST(MON, '10:20'), 'con_0002');
      expect(starts(await find())).toEqual(['09:00', '11:00']);
    });

    it('drops slots overlapping the host\'s booked appointments (any calendar of the host) but not cancelled ones', async () => {
      const appt = await book(IST(MON, '10:00'));
      expect(starts(await find())).toEqual(['09:00', '09:30', '10:30', '11:00', '11:30']);
      const other = store.c('calendars').insert({ name: 'Other', description: '', timeZone: 'Asia/Kolkata', hostId, durationMinutes: 60, bufferMinutes: 0, visibility: 'public', archived: false });
      const a = appts.actions.find((x) => x.id === 'M21.A01')!;
      await a.handler(a.input.parse({ calendarId: other.id, contactId: 'con_0002', startAt: IST(MON, '11:00') }), ctx);
      expect(starts(await find())).toEqual(['09:00', '09:30', '10:30']);
      store.c('appointments').update(appt.id, { status: 'cancelled' });
      expect(starts(await find())).toEqual(['09:00', '09:30', '10:00', '10:30']);
    });

    it('drops slots overlapping blocks (partial overlap removes the slot)', async () => {
      await run('M22.A05', { calendarId: calId, startAt: IST(MON, '09:45'), endAt: IST(MON, '10:15') });
      expect(starts(await find())).toEqual(['09:00', '10:30', '11:00', '11:30']);
    });

    it('date overrides replace the weekly hours for that date (including a day off)', async () => {
      await run('M22.A03', { calendarId: calId, date: MON, windows: [{ start: '14:00', end: '15:00' }] });
      expect(starts(await find())).toEqual(['14:00', '14:30']);
      await run('M22.A03', { calendarId: calId, date: MON, windows: [] });
      expect((await find()).total).toBe(0);
      await run('M22.A03', { calendarId: calId, date: '2026-12-19', windows: [{ start: '10:00', end: '11:00' }] }); // a Saturday with no weekly hours
      expect(starts(await find({ fromDate: '2026-12-19', toDate: '2026-12-19' }))).toEqual(['10:00', '10:30']);
    });

    it('honours minimum notice (from now, 10:00 IST on Thu 2026-12-17)', async () => {
      store.c('availability').update(store.c('availability').find((a) => a.calendarId === calId)[0]!.id, { weeklyHours: { mon: [], tue: [], wed: [], thu: [DAY, { start: '13:00', end: '15:00' }], fri: [], sat: [], sun: [] } });
      const day = { fromDate: '2026-12-17', toDate: '2026-12-17' };
      expect(starts(await run('M22.A09', { calendarId: calId, ...day }))).toEqual(['10:00', '10:30', '11:00', '11:30', '13:00', '13:30', '14:00', '14:30']);
      await run('M22.A07', { calendarId: calId, minNoticeMinutes: 90 });
      expect(starts(await run('M22.A09', { calendarId: calId, ...day }))).toEqual(['11:30', '13:00', '13:30', '14:00', '14:30']);
      await run('M22.A07', { calendarId: calId, minNoticeMinutes: 60 * 24 });
      expect((await run('M22.A09', { calendarId: calId, ...day })).total).toBe(0);
    });

    it('honours the maximum horizon (slot start must be within now + N days)', async () => {
      await run('M22.A08', { calendarId: calId, maxHorizonDays: 4 }); // until Mon 2026-12-21 10:00 IST
      expect(starts(await find())).toEqual(['09:00', '09:30', '10:00']);
      await run('M22.A08', { calendarId: calId, maxHorizonDays: 3 });
      expect((await find()).total).toBe(0);
    });

    it('defaults to 14 days from today, caps with limit but reports the total, and validates the range', async () => {
      const r = await run('M22.A09', { calendarId: calId, limit: 5 });
      expect(r.items).toHaveLength(5);
      expect(r.total).toBe(12); // Mondays 12-21 and 12-28, six slots each (horizon 60 days)
      await expect(run('M22.A09', { calendarId: calId, fromDate: MON, toDate: '2026-12-01' })).rejects.toMatchObject({ code: 'VALIDATION' });
      await expect(run('M22.A09', { calendarId: calId, fromDate: MON, toDate: '2027-06-01' })).rejects.toMatchObject({ code: 'VALIDATION' });
      store.c('calendars').update(calId, { archived: true });
      await expect(find()).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    });

    it('a slot returned by Find available slots can be booked, and then disappears', async () => {
      const first = (await find()).items[0];
      await book(first.startAt);
      expect(starts(await find())).not.toContain('09:00');
    });

    it('clock advance moves "today" (default fromDate follows the injected clock)', async () => {
      advance(4 * 86_400_000); // Mon 2026-12-21 10:00 IST
      const r = await run('M22.A09', { calendarId: calId, toDate: MON });
      expect(starts(r)).toEqual(['10:00', '10:30', '11:00', '11:30']);
    });
  });

  it('Check scheduling conflicts reports appointment and block overlaps, ignores the excluded appointment, and flags hours', async () => {
    const appt = await book(IST(MON, '10:00'));
    await run('M22.A05', { calendarId: calId, startAt: IST(MON, '11:00'), endAt: IST(MON, '11:30'), reason: 'Call' });
    const r = await run('M22.A10', { calendarId: calId, startAt: IST(MON, '10:15'), endAt: IST(MON, '11:15') });
    expect(r.hasConflicts).toBe(true);
    expect(r.conflicts.map((c: { type: string; id: string }) => `${c.type}:${c.id}`)).toEqual([`appointment:${appt.id}`, 'block:blk_1']);
    expect(r.withinWorkingHours).toBe(true);
    const own = await run('M22.A10', { calendarId: calId, startAt: IST(MON, '10:00'), endAt: IST(MON, '10:30'), excludeAppointmentId: appt.id });
    expect(own).toMatchObject({ hasConflicts: false, conflicts: [] });
    const adjacent = await run('M22.A10', { calendarId: calId, startAt: IST(MON, '10:30'), endAt: IST(MON, '11:00') });
    expect(adjacent.hasConflicts).toBe(false);
    expect((await run('M22.A10', { calendarId: calId, startAt: IST(MON, '07:00'), endAt: IST(MON, '07:30') })).withinWorkingHours).toBe(false);
    const byHost = await run('M22.A10', { hostId, startAt: IST(MON, '10:00'), endAt: IST(MON, '10:30') });
    expect(byHost.conflicts.map((c: { id: string }) => c.id)).toEqual([appt.id]);
    expect(byHost.withinWorkingHours).toBeNull();
    await expect(run('M22.A10', { startAt: IST(MON, '10:00'), endAt: IST(MON, '10:30') })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M22.A10', { calendarId: 'cal_9999', startAt: IST(MON, '10:00'), endAt: IST(MON, '10:30') })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
