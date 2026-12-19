import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';

import mod from './m24-events.ts';

let store: Store;
let ctx: HandlerContext<Store>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any
const advance = (ms: number): void => (store.clock as unknown as { advance(ms: number): void }).advance(ms);

let eventId: string;
let contacts: string[];

beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
  contacts = store.c('contacts').all().slice(0, 6).map((c) => c.id);
  // a fresh published event with 2 seats, in the future
  eventId = store.c('events').insert({
    name: 'Tiny Workshop', description: '', location: 'Online', startAt: '2027-01-10T10:00:00.000Z', endAt: '2027-01-10T12:00:00.000Z', capacity: 2, status: 'published', hostId: null,
  }).id;
});

describe('M24 Events', () => {
  it('has the 10 catalog actions with exact names and risk tags', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Create event', 'Get event details', 'Search events', 'Update event details', 'Set event capacity', 'Register attendee',
      'Cancel attendee registration', 'Add attendee to waitlist', 'Promote waitlisted attendee', 'Check in attendee',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M24.A02': 'read', 'M24.A03': 'read', 'M24.A01': 'write', 'M24.A06': 'write', 'M24.A07': 'destructive', 'M24.A10': 'write' });
  });

  it('create: draft event, end after start, host must be active', async () => {
    const e = await run('M24.A01', { name: 'Demo day', startAt: '2027-02-01T10:00:00Z', endAt: '2027-02-01T11:00:00Z', capacity: 20 });
    expect(e).toMatchObject({ status: 'draft', capacity: 20, location: 'Online', hostId: null });
    await expect(run('M24.A01', { name: 'Bad', startAt: '2027-02-01T11:00:00Z', endAt: '2027-02-01T10:00:00Z', capacity: 5 })).rejects.toMatchObject({ code: 'VALIDATION' });
    const off = store.c('users').find((u) => u.status === 'deactivated')[0]!;
    await expect(run('M24.A01', { name: 'Bad', startAt: '2027-02-01T10:00:00Z', endAt: '2027-02-01T11:00:00Z', capacity: 5, hostId: off.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(() => act('M24.A01').input.parse({ name: 'x', startAt: 'a', endAt: 'b', capacity: 0 })).toThrow();
  });

  it('search: status, host and start window filters', async () => {
    const r = await run('M24.A03', { statuses: ['published'], startFrom: '2027-01-10T00:00:00Z', startTo: '2027-01-11T00:00:00Z' });
    expect(r.items.map((e: { id: string }) => e.id)).toContain(eventId);
    expect(r.items.every((e: { status: string }) => e.status === 'published')).toBe(true);
  });

  it('update: not for cancelled/completed events; time range stays valid', async () => {
    await expect(run('M24.A04', { id: eventId, startAt: '2027-01-10T13:00:00Z' })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(await run('M24.A04', { id: eventId, location: 'Room 4' })).toMatchObject({ location: 'Room 4' });
    const done = store.c('events').find((e) => e.status === 'completed')[0]!;
    await expect(run('M24.A04', { id: done.id, name: 'x' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('registering beyond capacity goes to the waitlist; duplicates are rejected', async () => {
    const [a, b, c] = contacts as [string, string, string];
    expect(await run('M24.A06', { eventId, contactId: a })).toMatchObject({ status: 'registered' });
    expect(await run('M24.A06', { eventId, contactId: b })).toMatchObject({ status: 'registered' });
    const third = await run('M24.A06', { eventId, contactId: c });
    expect(third.status).toBe('waitlisted');
    await expect(run('M24.A06', { eventId, contactId: c })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M24.A06', { eventId, contactId: a })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('registration needs a published, not-ended event and a usable contact', async () => {
    const draft = store.c('events').insert({ name: 'Draft', description: '', location: '', startAt: '2027-01-10T10:00:00Z', endAt: '2027-01-10T12:00:00Z', capacity: 5, status: 'draft', hostId: null });
    await expect(run('M24.A06', { eventId: draft.id, contactId: contacts[0] })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const past = store.c('events').insert({ name: 'Past', description: '', location: '', startAt: '2026-11-01T10:00:00Z', endAt: '2026-11-01T12:00:00Z', capacity: 5, status: 'published', hostId: null });
    await expect(run('M24.A06', { eventId: past.id, contactId: contacts[0] })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M24.A06', { eventId, contactId: 'con_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(store.c('eventRegistrations').count((r) => r.eventId === draft.id || r.eventId === past.id)).toBe(0);
  });

  it('promote works only when a seat is free, and only for waitlisted registrations', async () => {
    const [a, b, c, d] = contacts as [string, string, string, string];
    const ra = await run('M24.A06', { eventId, contactId: a });
    await run('M24.A06', { eventId, contactId: b });
    const rc = await run('M24.A06', { eventId, contactId: c });
    await run('M24.A06', { eventId, contactId: d });
    await expect(run('M24.A09', { id: rc.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' }); // full
    await expect(run('M24.A09', { id: ra.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' }); // not waitlisted
    await run('M24.A07', { id: ra.id });
    expect(await run('M24.A09', { eventId, contactId: c })).toMatchObject({ id: rc.id, status: 'registered' });
    const rd = store.c('eventRegistrations').find((r) => r.contactId === d && r.eventId === eventId)[0]!;
    await expect(run('M24.A09', { id: rd.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' }); // full again
  });

  it('cancel: registered or waitlisted only, by id or by event + contact; frees the seat', async () => {
    const [a, b, c] = contacts as [string, string, string];
    await run('M24.A06', { eventId, contactId: a });
    const rb = await run('M24.A06', { eventId, contactId: b });
    const rc = await run('M24.A06', { eventId, contactId: c });
    expect(await run('M24.A07', { eventId, contactId: c })).toMatchObject({ id: rc.id, status: 'cancelled' });
    await expect(run('M24.A07', { id: rc.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M24.A07', { eventId, contactId: c })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(run('M24.A07', { eventId })).rejects.toMatchObject({ code: 'VALIDATION' });
    await run('M24.A10', { id: rb.id });
    await expect(run('M24.A07', { id: rb.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    // c can register again after cancelling (a new registration), and a seat is free for nobody: a + b(checked in) hold both seats
    expect((await run('M24.A06', { eventId, contactId: c })).status).toBe('waitlisted');
  });

  it('explicit waitlist: allowed even with free seats, then promoted by id', async () => {
    const w = await run('M24.A08', { eventId, contactId: contacts[0] });
    expect(w.status).toBe('waitlisted');
    await expect(run('M24.A08', { eventId, contactId: contacts[0] })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await run('M24.A09', { id: w.id })).toMatchObject({ status: 'registered' });
  });

  it('capacity cannot drop below the seats taken; waitlisted people do not take seats', async () => {
    const [a, b, c] = contacts as [string, string, string];
    await run('M24.A06', { eventId, contactId: a });
    await run('M24.A06', { eventId, contactId: b });
    await run('M24.A06', { eventId, contactId: c }); // waitlisted
    await expect(run('M24.A05', { id: eventId, capacity: 1 })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(await run('M24.A05', { id: eventId, capacity: 2 })).toMatchObject({ capacity: 2 });
    expect(await run('M24.A05', { id: eventId, capacity: 3 })).toMatchObject({ capacity: 3 });
    const wl = store.c('eventRegistrations').find((r) => r.contactId === c && r.eventId === eventId)[0]!;
    expect(await run('M24.A09', { id: wl.id })).toMatchObject({ status: 'registered' });
  });

  it('check-in: only registered attendees, stamps the clock, never twice; checked-in people still hold a seat', async () => {
    const [a, b, c] = contacts as [string, string, string];
    const ra = await run('M24.A06', { eventId, contactId: a });
    await run('M24.A06', { eventId, contactId: b });
    const rc = await run('M24.A06', { eventId, contactId: c });
    await expect(run('M24.A10', { id: rc.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' }); // waitlisted
    advance(60_000);
    const ci = await run('M24.A10', { id: ra.id });
    expect(ci).toMatchObject({ status: 'checked_in', checkedInAt: store.clock.now().toISOString() });
    await expect(run('M24.A10', { id: ra.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M24.A09', { id: rc.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    store.c('events').update(eventId, { status: 'cancelled' });
    const rb = store.c('eventRegistrations').find((r) => r.contactId === b && r.eventId === eventId)[0]!;
    await expect(run('M24.A10', { id: rb.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('register and waitlist honour the idempotency key (a retry returns the same record)', async () => {
    ctx = { ...ctx, idempotencyKey: 't1:s1:0' };
    const r1 = await run('M24.A06', { eventId, contactId: contacts[0] });
    const r2 = await run('M24.A06', { eventId, contactId: contacts[0] });
    expect(r2.id).toBe(r1.id);
    expect(store.c('eventRegistrations').count((r) => r.eventId === eventId)).toBe(1);
  });
});
