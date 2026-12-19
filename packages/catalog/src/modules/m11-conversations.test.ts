import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';
import mod from './m11-conversations.ts';
import sms from './m12-sms.ts';

let store: Store;
let ctx: HandlerContext<Store>;
beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const find = (m: { actions: ActionDef<any, any, Store>[] }, id: string): ActionDef<any, any, Store> => m.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => find(mod, id).handler(find(mod, id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any

describe('M11 Conversations', () => {
  it('has the 10 catalog actions with exact names and D-12 risks', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Get conversation', 'Search conversations', 'Assign conversation owner', 'Mark conversation read', 'Mark conversation unread',
      'Close conversation', 'Reopen conversation', 'Add internal comment', 'Summarize conversation history', 'List unanswered conversations',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M11.A01': 'read', 'M11.A02': 'read', 'M11.A09': 'read', 'M11.A10': 'read', 'M11.A06': 'write', 'M11.A08': 'write' });
  });

  it('assign owner refuses deactivated users', async () => {
    const conv = store.c('conversations').all()[0]!;
    const off = store.c('users').find((u) => u.status === 'deactivated')[0]!;
    await expect(run('M11.A03', { id: conv.id, ownerId: off.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M11.A03', { id: conv.id, ownerId: 'usr_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const active = store.c('users').find((u) => u.status === 'active')[0]!;
    expect(await run('M11.A03', { id: conv.id, ownerId: active.id })).toMatchObject({ ownerId: active.id });
  });

  it('read / unread toggle and are repeatable', async () => {
    const conv = store.c('conversations').all()[0]!;
    expect(await run('M11.A04', { id: conv.id })).toMatchObject({ unread: false });
    expect(await run('M11.A04', { id: conv.id })).toMatchObject({ unread: false });
    expect(await run('M11.A05', { id: conv.id })).toMatchObject({ unread: true });
  });

  it('close / reopen follow the state machine', async () => {
    const open = store.c('conversations').find((c) => c.status === 'open')[0]!;
    await expect(run('M11.A07', { id: open.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await run('M11.A06', { id: open.id })).toMatchObject({ status: 'closed' });
    await expect(run('M11.A06', { id: open.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await run('M11.A07', { id: open.id })).toMatchObject({ status: 'open' });
  });

  it('internal comment defaults the author to the actor and numbers comments', async () => {
    const conv = store.c('conversations').find((c) => c.comments.length === 0)[0]!;
    const a = await run('M11.A08', { id: conv.id, body: 'First' });
    expect(a.comments).toEqual([{ id: 'cm_1', authorId: 'usr_0001', body: 'First', at: store.clock.now().toISOString() }]);
    const b = await run('M11.A08', { id: conv.id, body: 'Second' });
    expect(b.comments.map((c: { id: string }) => c.id)).toEqual(['cm_1', 'cm_2']);
    await expect(run('M11.A08', { id: conv.id, body: 'x', authorId: 'usr_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const off = store.c('users').find((u) => u.status === 'deactivated')[0]!;
    await expect(run('M11.A08', { id: conv.id, body: 'x', authorId: off.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('M11.A10 matches the definition: open, last message inbound, nothing outbound after it', async () => {
    const res = await run('M11.A10', { limit: 200 });
    const expected = store.c('conversations').find((c) => c.status === 'open' && c.lastInboundAt !== null
      && (c.lastOutboundAt === null || Date.parse(c.lastOutboundAt) < Date.parse(c.lastInboundAt)));
    expect(res.total).toBe(expected.length);
    expect(res.total).toBeGreaterThan(0);
    expect(res.items.every((i: { waitingHours: number }) => i.waitingHours >= 0)).toBe(true);
    // oldest waiting first
    const times = res.items.map((i: { lastInboundAt: string }) => i.lastInboundAt);
    expect([...times].sort()).toEqual(times);
  });

  it('M11.A10 filters by owner and olderThanHours', async () => {
    const all = await run('M11.A10', { limit: 200 });
    const withOwner = all.items.find((i: { ownerId: string | null }) => i.ownerId)!;
    const byOwner = await run('M11.A10', { ownerId: withOwner.ownerId, limit: 200 });
    expect(byOwner.items.every((i: { ownerId: string }) => i.ownerId === withOwner.ownerId)).toBe(true);
    const old = await run('M11.A10', { olderThanHours: 72, limit: 200 });
    expect(old.items.every((i: { waitingHours: number }) => i.waitingHours >= 72)).toBe(true);
    expect(old.total).toBeLessThanOrEqual(all.total);
    await expect(run('M11.A10', { ownerId: 'usr_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('an inbound SMS makes the thread unanswered; an outbound reply clears it', async () => {
    const contact = store.c('contacts').insert({
      firstName: 'Test', lastName: 'Texter', email: null, phone: '+1-555-0142', companyId: null, ownerId: null, source: 'test', timezone: 'UTC', city: 'X',
      communicationPreferences: { sms: true, email: true, phone: true, preferredChannel: null, smsOptOutAt: null, emailUnsubscribedAt: null },
      relationships: [], mergedIntoId: null, archived: false,
    });
    const inbound = await find(sms, 'M12.A09').handler({ contactId: contact.id, body: 'Hello?' }, ctx);
    const convId = inbound.conversation.id as string;
    expect((await run('M11.A10', { limit: 200 })).items.map((i: { id: string }) => i.id)).toContain(convId);
    await find(sms, 'M12.A03').handler({ contactId: contact.id, body: 'Hi!' }, ctx);
    expect((await run('M11.A10', { limit: 200 })).items.map((i: { id: string }) => i.id)).not.toContain(convId);
  });

  it('summarize reports counts, last direction and awaiting-reply', async () => {
    const conv = store.c('conversations').find((c) => c.channel === 'sms' && c.lastInboundAt !== null)[0]!;
    const s = await run('M11.A09', { id: conv.id });
    expect(s.messageCount).toBe(store.c('smsMessages').count((m) => m.conversationId === conv.id));
    expect(s.inboundCount + s.outboundCount).toBe(s.messageCount);
    expect(s.summary).toContain('sms thread');
    const chat = store.c('conversations').find((c) => c.channel === 'chat')[0]!;
    expect((await run('M11.A09', { id: chat.id })).messageCount).toBe(0);
  });

  it('search: unassigned and unread derived filters', async () => {
    const un = await run('M11.A02', { unassigned: true, limit: 200 });
    expect(un.total).toBe(store.c('conversations').count((c) => c.ownerId === null));
    const unread = await run('M11.A02', { unread: true, limit: 200 });
    expect(unread.total).toBe(store.c('conversations').count((c) => c.unread));
  });
});
