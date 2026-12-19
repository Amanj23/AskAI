import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';

import mod from './m20-calendars.ts';

let store: Store;
let ctx: HandlerContext<Store>;
beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any

const activeUser = (n = 0) => store.c('users').find((u) => u.status === 'active')[n]!;

describe('M20 Calendars', () => {
  it('has the 10 catalog actions with exact names and risks', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Create calendar', 'Get calendar settings', 'List calendars', 'Update calendar details', 'Set calendar timezone',
      'Assign calendar host', 'Set appointment duration', 'Set booking buffer', 'Set calendar visibility', 'Archive calendar',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M20.A01': 'write', 'M20.A02': 'read', 'M20.A03': 'read', 'M20.A04': 'write', 'M20.A10': 'destructive' });
  });

  it('create applies defaults, validates host and zone, and adds default availability', async () => {
    const c = await run('M20.A01', { name: 'Sales Intro' });
    expect(c).toMatchObject({ durationMinutes: 30, bufferMinutes: 0, visibility: 'public', timeZone: store.clock.timeZone, hostId: null, archived: false });
    const av = store.c('availability').find((a) => a.calendarId === c.id);
    expect(av).toHaveLength(1);
    expect(av[0]!.weeklyHours.mon).toEqual([{ start: '09:00', end: '17:00' }]);
    expect(av[0]!.weeklyHours.sat).toEqual([]);
    await expect(run('M20.A01', { name: 'sales intro' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M20.A01', { name: 'Bad TZ', timeZone: 'Mars/Olympus' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M20.A01', { name: 'Ghost host', hostId: 'usr_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const off = store.c('users').find((u) => u.status === 'deactivated')[0]!;
    await expect(run('M20.A01', { name: 'Off host', hostId: off.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(store.c('calendars').count((x) => x.name === 'Bad TZ' || x.name === 'Off host')).toBe(0);
  });

  it('get settings includes availability and the upcoming booked count', async () => {
    const cal = store.c('calendars').all()[0]!;
    const g = await run('M20.A02', { id: cal.id });
    expect(g).toMatchObject({ id: cal.id, name: cal.name });
    expect(g.availability).toMatchObject({ minNoticeMinutes: expect.any(Number) });
    const now = store.clock.now().getTime();
    expect(g.upcomingBookedAppointments).toBe(store.c('appointments').count((a) => a.calendarId === cal.id && a.status === 'booked' && Date.parse(a.startAt) >= now));
  });

  it('list filters by visibility and host; archived hidden by default', async () => {
    const priv = await run('M20.A03', { visibility: 'private', limit: 200 });
    expect(priv.total).toBe(store.c('calendars').count((c) => c.visibility === 'private' && !c.archived));
    const host = store.c('calendars').all()[0]!.hostId!;
    const byHost = await run('M20.A03', { hostIds: [host], limit: 200 });
    expect(byHost.items.every((c: { hostId: string }) => c.hostId === host)).toBe(true);
  });

  it('settings setters validate their inputs', async () => {
    const cal = store.c('calendars').all()[0]!;
    expect(await run('M20.A07', { id: cal.id, durationMinutes: 45 })).toMatchObject({ durationMinutes: 45 });
    expect(act('M20.A07').input.safeParse({ id: cal.id, durationMinutes: 2 }).success).toBe(false);
    expect(act('M20.A07').input.safeParse({ id: cal.id, durationMinutes: 30.5 }).success).toBe(false);
    expect(await run('M20.A08', { id: cal.id, bufferMinutes: 0 })).toMatchObject({ bufferMinutes: 0 });
    expect(act('M20.A08').input.safeParse({ id: cal.id, bufferMinutes: -5 }).success).toBe(false);
    expect(await run('M20.A05', { id: cal.id, timeZone: 'Europe/London' })).toMatchObject({ timeZone: 'Europe/London' });
    await expect(run('M20.A05', { id: cal.id, timeZone: 'Europe/London' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M20.A05', { id: cal.id, timeZone: 'Nowhere/City' })).rejects.toMatchObject({ code: 'VALIDATION' });
    const vis = cal.visibility === 'public' ? 'private' : 'public';
    expect(await run('M20.A09', { id: cal.id, visibility: vis })).toMatchObject({ visibility: vis });
    await expect(run('M20.A09', { id: cal.id, visibility: vis })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('update details needs a field and prevents name clashes', async () => {
    const [a, b] = store.c('calendars').all();
    await expect(run('M20.A04', { id: a!.id })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M20.A04', { id: a!.id, name: b!.name.toUpperCase() })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await run('M20.A04', { id: a!.id, description: 'New text' })).toMatchObject({ description: 'New text', name: a!.name });
    expect(await run('M20.A04', { id: a!.id, name: 'Renamed' })).toMatchObject({ name: 'Renamed' });
  });

  it('assign host requires an active user', async () => {
    const cal = store.c('calendars').all()[0]!;
    const off = store.c('users').find((u) => u.status === 'deactivated')[0]!;
    await expect(run('M20.A06', { id: cal.id, hostId: off.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M20.A06', { id: cal.id, hostId: 'usr_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await run('M20.A06', { id: cal.id, hostId: activeUser(2).id })).toMatchObject({ hostId: activeUser(2).id });
  });

  it('archive is blocked by upcoming booked appointments, then allowed once cleared; archived calendars are frozen', async () => {
    const now = store.clock.now().getTime();
    const busy = store.c('calendars').all().find((c) => store.c('appointments').count((a) => a.calendarId === c.id && a.status === 'booked' && Date.parse(a.startAt) >= now) > 0)!;
    await expect(run('M20.A10', { id: busy.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(store.c('calendars').require(busy.id).archived).toBe(false);
    for (const a of store.c('appointments').find((x) => x.calendarId === busy.id && x.status === 'booked' && Date.parse(x.startAt) >= now)) {
      store.c('appointments').update(a.id, { status: 'cancelled', cancelledReason: 'test' });
    }
    expect(await run('M20.A10', { id: busy.id })).toMatchObject({ archived: true });
    await expect(run('M20.A10', { id: busy.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M20.A07', { id: busy.id, durationMinutes: 20 })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const hidden = await run('M20.A03', { limit: 200 });
    expect(hidden.items.map((c: { id: string }) => c.id)).not.toContain(busy.id);
  });
});
