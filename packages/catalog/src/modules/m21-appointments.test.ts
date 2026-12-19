import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';
import mod from './m21-appointments.ts';

let store: Store;
let ctx: HandlerContext<Store>;
let hostId: string;
let cal: { id: string };
let contactA: string;
let contactB: string;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any
const advance = (ms: number): void => (store.clock as unknown as { advance(ms: number): void }).advance(ms);

// Clock is 2026-12-17T10:00+05:30 (04:30Z). All times below are far from seeded appointments because the host is a fresh user.
const T = (h: number, m = 0): string => new Date(Date.UTC(2027, 0, 5, h, m)).toISOString();

beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
  hostId = store.c('users').insert({ name: 'Test Host', email: 'host@acme-demo.test', role: 'sales_rep', status: 'active', lastLoginAt: null }).id;
  cal = store.c('calendars').insert({
    name: 'Test Cal', description: '', timeZone: 'Asia/Kolkata', hostId, durationMinutes: 30, bufferMinutes: 0, visibility: 'public', archived: false,
  });
  store.c('availability').insert({
    calendarId: cal.id,
    weeklyHours: { mon: [], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] }, dateOverrides: [],
    blocks: [{ id: 'blk_1', startAt: T(12), endAt: T(13), reason: 'Lunch' }], minNoticeMinutes: 0, maxHorizonDays: 90,
  });
  [contactA, contactB] = store.c('contacts').all().slice(0, 2).map((c) => c.id) as [string, string];
});

describe('M21 Appointments', () => {
  it('has the 10 catalog actions with exact names and D-12 risk tags', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Create appointment', 'Get appointment details', 'Search appointments', 'Reschedule appointment', 'Cancel appointment',
      'Assign appointment host', 'Add appointment attendee', 'Remove appointment attendee', 'Mark attendee no-show', 'Mark appointment completed',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M21.A01': 'write', 'M21.A02': 'read', 'M21.A03': 'read', 'M21.A05': 'destructive', 'M21.A08': 'destructive', 'M21.A10': 'write' });
  });

  it('create: defaults host, title and end from the calendar and records the contact as attendee', async () => {
    const a = await run('M21.A01', { calendarId: cal.id, contactId: contactA, startAt: T(9) });
    expect(a).toMatchObject({ hostId, title: 'Test Cal', status: 'booked', endAt: T(9, 30), attendees: [{ contactId: contactA, noShow: false }] });
  });

  it('create: overlap with the host\'s booked appointment is a CONFLICT; back-to-back is fine; other statuses do not block', async () => {
    await run('M21.A01', { calendarId: cal.id, contactId: contactA, startAt: T(9) });
    await expect(run('M21.A01', { calendarId: cal.id, contactId: contactB, startAt: T(9, 15) })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M21.A01', { calendarId: cal.id, contactId: contactB, startAt: T(8, 45) })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await run('M21.A01', { calendarId: cal.id, contactId: contactB, startAt: T(9, 30) })).toMatchObject({ status: 'booked' });
    const first = store.c('appointments').find((x) => x.startAt === T(9))[0]!;
    await run('M21.A05', { id: first.id });
    expect(await run('M21.A01', { calendarId: cal.id, contactId: contactB, startAt: T(9) })).toMatchObject({ status: 'booked' });
  });

  it('create: the host\'s appointments on other calendars also conflict, and availability blocks conflict', async () => {
    const other = store.c('calendars').insert({
      name: 'Other', description: '', timeZone: 'Asia/Kolkata', hostId, durationMinutes: 60, bufferMinutes: 0, visibility: 'public', archived: false,
    });
    await run('M21.A01', { calendarId: other.id, contactId: contactA, startAt: T(10) });
    await expect(run('M21.A01', { calendarId: cal.id, contactId: contactB, startAt: T(10, 30) })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M21.A01', { calendarId: cal.id, contactId: contactB, startAt: T(12, 30) })).rejects.toMatchObject({ code: 'CONFLICT', details: { conflicts: [{ type: 'block', id: 'blk_1' }] } });
    expect(await run('M21.A01', { calendarId: cal.id, contactId: contactB, startAt: T(13) })).toMatchObject({ status: 'booked' });
  });

  it('create: rejects past starts, archived calendars and inactive hosts, leaving the store unchanged', async () => {
    const before = store.c('appointments').count();
    await expect(run('M21.A01', { calendarId: cal.id, contactId: contactA, startAt: '2026-12-01T10:00:00Z' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M21.A01', { calendarId: 'cal_9999', contactId: contactA, startAt: T(9) })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const off = store.c('users').find((u) => u.status === 'deactivated')[0]!;
    await expect(run('M21.A01', { calendarId: cal.id, contactId: contactA, startAt: T(9), hostId: off.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    store.c('calendars').update(cal.id, { archived: true });
    await expect(run('M21.A01', { calendarId: cal.id, contactId: contactA, startAt: T(9) })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(store.c('appointments').count()).toBe(before);
  });

  it('search: contactIds matches primary contact or attendee; statuses, host, calendar and start window filters', async () => {
    const a = await run('M21.A01', { calendarId: cal.id, contactId: contactA, startAt: T(9) });
    await run('M21.A07', { id: a.id, contactId: contactB });
    const b = await run('M21.A01', { calendarId: cal.id, contactId: contactA, startAt: T(10) });
    await run('M21.A05', { id: b.id });
    const ids = async (f: object): Promise<string[]> => (await run('M21.A03', { calendarId: cal.id, ...f })).items.map((x: { id: string }) => x.id);
    expect(await ids({ contactIds: [contactB] })).toEqual([a.id]);
    expect(await ids({ contactIds: [contactA] })).toEqual([a.id, b.id]);
    expect(await ids({ statuses: ['booked'] })).toEqual([a.id]);
    expect(await ids({ hostId })).toEqual([a.id, b.id]);
    expect(await ids({ startFrom: T(9, 30), startTo: T(11) })).toEqual([b.id]);
  });

  it('reschedule: keeps the duration, ignores itself when checking conflicts, and rejects conflicts, past times and non-booked appointments', async () => {
    const a = await run('M21.A01', { calendarId: cal.id, contactId: contactA, startAt: T(9) });
    const b = await run('M21.A01', { calendarId: cal.id, contactId: contactB, startAt: T(10) });
    expect(await run('M21.A04', { id: a.id, startAt: T(9, 15) })).toMatchObject({ startAt: T(9, 15), endAt: T(9, 45) });
    await expect(run('M21.A04', { id: a.id, startAt: T(10, 15) })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M21.A04', { id: a.id, startAt: T(12, 15) })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M21.A04', { id: a.id, startAt: '2026-12-01T10:00:00Z' })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(store.c('appointments').require(a.id).startAt).toBe(T(9, 15));
    await run('M21.A05', { id: b.id });
    await expect(run('M21.A04', { id: b.id, startAt: T(15) })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('cancel: only booked, stores the reason, never twice', async () => {
    const a = await run('M21.A01', { calendarId: cal.id, contactId: contactA, startAt: T(9) });
    expect(await run('M21.A05', { id: a.id, reason: 'Customer asked' })).toMatchObject({ status: 'cancelled', cancelledReason: 'Customer asked' });
    await expect(run('M21.A05', { id: a.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    const done = store.c('appointments').find((x) => x.status === 'completed')[0]!;
    await expect(run('M21.A05', { id: done.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
  });

  it('assign host: new host must be active and free at that time', async () => {
    const a = await run('M21.A01', { calendarId: cal.id, contactId: contactA, startAt: T(9) });
    const other = store.c('users').insert({ name: 'Other Host', email: 'o@acme-demo.test', role: 'sales_rep', status: 'active', lastLoginAt: null });
    const busyCal = store.c('calendars').insert({ name: 'C2', description: '', timeZone: 'Asia/Kolkata', hostId: other.id, durationMinutes: 30, bufferMinutes: 0, visibility: 'public', archived: false });
    await run('M21.A01', { calendarId: busyCal.id, contactId: contactB, startAt: T(9, 10) });
    await expect(run('M21.A06', { id: a.id, hostId: other.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    const off = store.c('users').find((u) => u.status === 'deactivated')[0]!;
    await expect(run('M21.A06', { id: a.id, hostId: off.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const free = store.c('users').insert({ name: 'Free Host', email: 'f@acme-demo.test', role: 'sales_rep', status: 'active', lastLoginAt: null });
    expect(await run('M21.A06', { id: a.id, hostId: free.id })).toMatchObject({ hostId: free.id });
  });

  it('attendees: no duplicates, primary contact cannot be removed, unknown attendee is NOT_FOUND', async () => {
    const a = await run('M21.A01', { calendarId: cal.id, contactId: contactA, startAt: T(9) });
    expect((await run('M21.A07', { id: a.id, contactId: contactB })).attendees).toHaveLength(2);
    await expect(run('M21.A07', { id: a.id, contactId: contactB })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M21.A08', { id: a.id, contactId: contactA })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect((await run('M21.A08', { id: a.id, contactId: contactB })).attendees).toEqual([{ contactId: contactA, noShow: false }]);
    await expect(run('M21.A08', { id: a.id, contactId: contactB })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('no-show and completed are only allowed once the start time has passed', async () => {
    const a = await run('M21.A01', { calendarId: cal.id, contactId: contactA, startAt: T(9) });
    await expect(run('M21.A09', { id: a.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M21.A10', { id: a.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(store.c('appointments').require(a.id).status).toBe('booked');
    advance(30 * 86_400_000); // 2027-01-16
    expect(await run('M21.A09', { id: a.id })).toMatchObject({ status: 'no_show', attendees: [{ contactId: contactA, noShow: true }] });
    await expect(run('M21.A09', { id: a.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    await expect(run('M21.A10', { id: a.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
  });

  it('no-show with several attendees keeps the appointment booked until everyone is a no-show; complete works after start', async () => {
    const a = await run('M21.A01', { calendarId: cal.id, contactId: contactA, startAt: T(9) });
    await run('M21.A07', { id: a.id, contactId: contactB });
    advance(30 * 86_400_000);
    const r = await run('M21.A09', { id: a.id, contactId: contactB });
    expect(r.status).toBe('booked');
    await expect(run('M21.A09', { id: a.id, contactId: contactB })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M21.A09', { id: a.id, contactId: 'con_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await run('M21.A10', { id: a.id })).toMatchObject({ status: 'completed' });
  });
});
