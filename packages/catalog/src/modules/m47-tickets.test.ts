import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';

let store: Store;
let ctx: HandlerContext<Store>;
beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});
import mod from './m47-tickets.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any

import { computeSla, SLA_TARGET_HOURS } from './m47-tickets.ts';

const HOUR = 3_600_000;
const agent = () => store.c('users').find((u) => u.role === 'support_agent' && u.status === 'active')[0]!;
const withEmail = () => store.c('contacts').all().find((c) => !!c.email && !c.communicationPreferences.emailUnsubscribedAt)!;

/** Make a ticket created `hoursAgo` hours before the frozen clock. */
async function ticketAged(hoursAgo: number, priority: 'low' | 'medium' | 'high' | 'urgent', responded = false): Promise<{ id: string }> {
  const t = await run('M47.A01', { subject: 'Aged', priority });
  const created = new Date(store.clock.now().getTime() - hoursAgo * HOUR).toISOString();
  return store.c('tickets').update(t.id, { createdAt: created, firstResponseAt: responded ? new Date(Date.parse(created) + HOUR).toISOString() : null }).after!;
}

describe('M47 Support Tickets', () => {
  it('has the 10 catalog actions with exact names and risk tags', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Create support ticket', 'Get ticket details', 'Search tickets', 'Assign ticket owner', 'Set ticket priority',
      'Update ticket status', 'Add internal ticket note', 'Reply to ticket requester', 'Link ticket to contact', 'Get ticket SLA status',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M47.A08': 'external', 'M47.A07': 'write', 'M47.A10': 'read', 'M47.A06': 'write' });
  });

  it('create: SLA due derives from priority; deactivated owner refused', async () => {
    const t = await run('M47.A01', { subject: 'Login broken', priority: 'urgent', ownerId: agent().id });
    expect(Date.parse(t.slaDueAt) - Date.parse(t.createdAt)).toBe(SLA_TARGET_HOURS.urgent * HOUR);
    expect(t).toMatchObject({ status: 'open', notes: [], replies: [], firstResponseAt: null });
    const off = store.c('users').find((u) => u.status === 'deactivated')[0]!;
    await expect(run('M47.A01', { subject: 'x', ownerId: off.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M47.A01', { subject: 'x', contactId: 'con_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('SLA: unanswered tickets go on_track -> at_risk -> breached by priority target', async () => {
    const hrs = SLA_TARGET_HOURS.high; // 8h
    const fresh = await ticketAged(1, 'high');
    const risky = await ticketAged(hrs * 0.8, 'high');
    const late = await ticketAged(hrs + 1, 'high');
    expect((await run('M47.A10', { id: fresh.id })).status).toBe('on_track');
    expect((await run('M47.A10', { id: risky.id })).status).toBe('at_risk');
    const b = await run('M47.A10', { id: late.id });
    expect(b).toMatchObject({ status: 'breached', responded: false, targetHours: hrs });
    expect(b.minutesRemaining).toBeLessThan(0);
    // The same age is fine for a lower priority.
    expect((await run('M47.A10', { id: (await ticketAged(hrs + 1, 'low')).id })).status).toBe('on_track');
  });

  it('SLA: answered tickets compare first response with the deadline', async () => {
    const ok = await ticketAged(100, 'medium', true); // answered after 1h of 24h
    expect(await run('M47.A10', { id: ok.id })).toMatchObject({ status: 'on_track', responded: true });
    const lateResp = await ticketAged(100, 'urgent');
    store.c('tickets').update(lateResp.id, { firstResponseAt: new Date(store.clock.now().getTime() - 90 * HOUR).toISOString() });
    expect((await run('M47.A10', { id: lateResp.id })).status).toBe('breached');
  });

  it('SLA boundary: exactly at deadline is still at_risk, one ms later breached', () => {
    const base = store.c('tickets').all()[0]!;
    const created = new Date(store.clock.now().getTime() - SLA_TARGET_HOURS[base.priority] * HOUR).toISOString();
    expect(computeSla({ ...base, createdAt: created, firstResponseAt: null }, store.clock).status).toBe('at_risk');
    const created2 = new Date(Date.parse(created) - 1).toISOString();
    expect(computeSla({ ...base, createdAt: created2, firstResponseAt: null }, store.clock).status).toBe('breached');
  });

  it('search by computed slaStatus matches computeSla over the store', async () => {
    const res = await run('M47.A03', { slaStatus: 'breached', limit: 200 });
    expect(res.total).toBe(store.c('tickets').count((t) => computeSla(t, store.clock).status === 'breached'));
    const un = await run('M47.A03', { unassigned: true, limit: 200 });
    expect(un.total).toBe(store.c('tickets').count((t) => t.ownerId === null));
  });

  it('priority change recomputes the SLA due date; closed tickets are frozen', async () => {
    const t = await run('M47.A01', { subject: 'x', priority: 'low' });
    const up = await run('M47.A05', { id: t.id, priority: 'urgent' });
    expect(Date.parse(up.slaDueAt) - Date.parse(up.createdAt)).toBe(4 * HOUR);
    await run('M47.A06', { id: t.id, status: 'closed' });
    await expect(run('M47.A05', { id: t.id, priority: 'low' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M47.A04', { id: t.id, ownerId: agent().id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('status workflow', async () => {
    const t = await run('M47.A01', { subject: 'x' });
    await expect(run('M47.A06', { id: t.id, status: 'open' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await run('M47.A06', { id: t.id, status: 'pending' })).toMatchObject({ status: 'pending' });
    expect(await run('M47.A06', { id: t.id, status: 'resolved' })).toMatchObject({ status: 'resolved' });
    await expect(run('M47.A06', { id: t.id, status: 'pending' })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    expect(await run('M47.A06', { id: t.id, status: 'closed' })).toMatchObject({ status: 'closed' });
    await expect(run('M47.A06', { id: t.id, status: 'resolved' })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    expect(await run('M47.A06', { id: t.id, status: 'open' })).toMatchObject({ status: 'open' });
  });

  it('assign owner must be active', async () => {
    const t = await run('M47.A01', { subject: 'x' });
    const off = store.c('users').find((u) => u.status === 'deactivated')[0]!;
    await expect(run('M47.A04', { id: t.id, ownerId: off.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect((await run('M47.A04', { id: t.id, ownerId: agent().id })).ownerId).toBe(agent().id);
  });

  it('internal notes are appended with unique ids and never touch the outbox', async () => {
    const t = await run('M47.A01', { subject: 'x' });
    const before = store.outbox.count();
    await run('M47.A07', { id: t.id, body: 'one' });
    const n = await run('M47.A07', { id: t.id, body: 'two', authorId: agent().id });
    expect(n.notes.map((x: { body: string }) => x.body)).toEqual(['one', 'two']);
    expect(new Set(n.notes.map((x: { id: string }) => x.id)).size).toBe(2);
    expect(n.notes[0].authorId).toBe('usr_0001');
    expect(store.outbox.count()).toBe(before);
    const seeded = store.c('tickets').find((x) => x.notes.length > 0)[0]!;
    const after = await run('M47.A07', { id: seeded.id, body: 'more' });
    expect(new Set(after.notes.map((x: { id: string }) => x.id)).size).toBe(seeded.notes.length + 1);
  });

  it('reply: external, needs requester email, sets first response, moves open -> pending', async () => {
    const t = await run('M47.A01', { subject: 'Help', contactId: withEmail().id });
    await expect(run('M47.A08', { id: (await run('M47.A01', { subject: 'orphan' })).id, body: 'hi' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const before = store.outbox.count();
    const r = await run('M47.A08', { id: t.id, body: 'We are on it.' });
    expect(r).toMatchObject({ status: 'pending', firstResponseAt: store.clock.now().toISOString() });
    expect(r.replies).toHaveLength(1);
    expect(store.outbox.count()).toBe(before + 1);
    expect(store.outbox.all().at(-1)).toMatchObject({ channel: 'email', payload: { kind: 'ticket_reply', ticketId: t.id, to: withEmail().email } });
    const r2 = await run('M47.A08', { id: t.id, body: 'Update' });
    expect(r2.firstResponseAt).toBe(r.firstResponseAt);
    expect(r2.replies).toHaveLength(2);
    await run('M47.A06', { id: t.id, status: 'closed' });
    await expect(run('M47.A08', { id: t.id, body: 'late' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('reply refuses unsubscribed requesters without sending anything', async () => {
    const c = withEmail();
    store.c('contacts').update(c.id, { communicationPreferences: { ...c.communicationPreferences, emailUnsubscribedAt: '2026-01-01T00:00:00.000Z' } });
    const t = await run('M47.A01', { subject: 'Help', contactId: c.id });
    const before = store.outbox.count();
    await expect(run('M47.A08', { id: t.id, body: 'hi' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(store.outbox.count()).toBe(before);
    expect(store.c('tickets').require(t.id).replies).toHaveLength(0);
  });

  it('link to contact: validates the contact and rejects a no-op', async () => {
    const t = await run('M47.A01', { subject: 'x' });
    const c = withEmail();
    expect((await run('M47.A09', { id: t.id, contactId: c.id })).contactId).toBe(c.id);
    await expect(run('M47.A09', { id: t.id, contactId: c.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M47.A09', { id: t.id, contactId: 'con_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
