import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';

let store: Store;
let ctx: HandlerContext<Store>;
beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});
import mod from './m45-reviews.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any

const contactWith = (channel: 'sms' | 'email'): string => store.c('contacts').all().find((c) =>
  (channel === 'sms' ? !!c.phone && !c.communicationPreferences.smsOptOutAt : !!c.email && !c.communicationPreferences.emailUnsubscribedAt)
  && store.c('reviewRequests').count((r) => r.contactId === c.id) === 0)!.id;

describe('M45 Reviews', () => {
  it('has the 10 catalog actions with exact names and risk tags', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Create review request', 'Send review request', 'Cancel unsent review request', 'List review requests', 'Record simulated customer review',
      'Search reviews', 'Get review details', 'Draft review response', 'Publish review response', 'Get review rating summary',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M45.A02': 'external', 'M45.A09': 'external', 'M45.A03': 'destructive', 'M45.A01': 'write', 'M45.A10': 'read', 'M45.A08': 'write' });
  });

  it('create request: needs the channel and no other open request', async () => {
    const contactId = contactWith('email');
    const r = await run('M45.A01', { contactId, channel: 'email' });
    expect(r).toMatchObject({ status: 'draft', sentAt: null });
    await expect(run('M45.A01', { contactId, channel: 'email' })).rejects.toMatchObject({ code: 'CONFLICT' });
    const noPhone = store.c('contacts').insert({ ...store.c('contacts').require(contactId), id: undefined, phone: null } as never);
    await expect(run('M45.A01', { contactId: noPhone.id, channel: 'sms' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('send is external and happens once', async () => {
    const contactId = contactWith('sms');
    const r = await run('M45.A01', { contactId, channel: 'sms' });
    const before = store.outbox.count();
    const sent = await run('M45.A02', { id: r.id });
    expect(sent).toMatchObject({ status: 'sent', sentAt: store.clock.now().toISOString() });
    expect(store.outbox.count()).toBe(before + 1);
    expect(store.outbox.all().at(-1)).toMatchObject({ channel: 'sms', payload: { kind: 'review_request', reviewRequestId: r.id } });
    await expect(run('M45.A02', { id: r.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(store.outbox.count()).toBe(before + 1);
  });

  it('send refuses cancelled requests and opted-out contacts', async () => {
    const cancelled = store.c('reviewRequests').find((r) => r.status === 'cancelled')[0]!;
    await expect(run('M45.A02', { id: cancelled.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    const contactId = contactWith('sms');
    const r = await run('M45.A01', { contactId, channel: 'sms' });
    const c = store.c('contacts').require(contactId);
    store.c('contacts').update(contactId, { communicationPreferences: { ...c.communicationPreferences, smsOptOutAt: '2026-01-01T00:00:00.000Z' } });
    const before = store.outbox.count();
    await expect(run('M45.A02', { id: r.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(store.outbox.count()).toBe(before);
  });

  it('cancel works only on unsent requests', async () => {
    const r = await run('M45.A01', { contactId: contactWith('email'), channel: 'email' });
    expect(await run('M45.A03', { id: r.id })).toMatchObject({ status: 'cancelled' });
    const sent = store.c('reviewRequests').find((x) => x.status === 'sent')[0]!;
    await expect(run('M45.A03', { id: sent.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
  });

  it('record review links to a sent request and completes it, once', async () => {
    const sent = store.c('reviewRequests').find((x) => x.status === 'sent')[0]!;
    const rev = await run('M45.A05', { requestId: sent.id, rating: 5, comment: 'Great', source: 'google' });
    expect(rev).toMatchObject({ requestId: sent.id, contactId: sent.contactId, responseStatus: 'none' });
    expect(store.c('reviewRequests').require(sent.id).status).toBe('completed');
    await expect(run('M45.A05', { requestId: sent.id, rating: 4 })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const draft = store.c('reviewRequests').find((x) => x.status === 'draft')[0]!;
    await expect(run('M45.A05', { requestId: draft.id, rating: 4 })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(store.c('reviewRequests').require(draft.id).status).toBe('draft');
    const sent2 = store.c('reviewRequests').find((x) => x.status === 'sent')[0]!;
    await expect(run('M45.A05', { requestId: sent2.id, contactId: 'con_0001' === sent2.contactId ? 'con_0002' : 'con_0001', rating: 4 })).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('record review without a request is a standalone review', async () => {
    const rev = await run('M45.A05', { rating: 2, comment: 'meh' });
    expect(rev).toMatchObject({ requestId: null, contactId: null, source: 'direct' });
  });

  it('search: rating range, unanswered', async () => {
    const low = await run('M45.A06', { maxRating: 2, limit: 200 });
    expect(low.total).toBe(store.c('reviews').count((r) => r.rating <= 2));
    const un = await run('M45.A06', { unanswered: true, limit: 200 });
    expect(un.total).toBe(store.c('reviews').count((r) => r.responseStatus !== 'published'));
  });

  it('response: draft then publish (external, once)', async () => {
    const rev = store.c('reviews').find((r) => r.responseStatus === 'none')[0]!;
    await expect(run('M45.A09', { id: rev.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const d = await run('M45.A08', { id: rev.id, text: 'Thanks!' });
    expect(d).toMatchObject({ responseStatus: 'draft', responseText: 'Thanks!', respondedAt: null });
    expect((await run('M45.A08', { id: rev.id, text: 'Thank you!' })).responseText).toBe('Thank you!');
    const before = store.outbox.count();
    const p = await run('M45.A09', { id: rev.id });
    expect(p).toMatchObject({ responseStatus: 'published', respondedAt: store.clock.now().toISOString() });
    expect(store.outbox.count()).toBe(before + 1);
    expect(store.outbox.all().at(-1)).toMatchObject({ channel: 'publish', payload: { kind: 'review_response', reviewId: rev.id } });
    await expect(run('M45.A09', { id: rev.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M45.A08', { id: rev.id, text: 'edit' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('rating summary: average and distribution', async () => {
    const all = store.c('reviews').all();
    const s = await run('M45.A10', {});
    expect(s.count).toBe(all.length);
    expect(s.average).toBe(Math.round((all.reduce((a, r) => a + r.rating, 0) / all.length) * 100) / 100);
    expect(Object.values(s.distribution).reduce((a: number, b) => a + (b as number), 0)).toBe(all.length);
    expect(s.distribution['5']).toBe(all.filter((r) => r.rating === 5).length);
    const g = await run('M45.A10', { source: 'google' });
    expect(g.count).toBe(all.filter((r) => r.source === 'google').length);
    const none = await run('M45.A10', { from: '2030-01-01T00:00:00Z' });
    expect(none).toMatchObject({ count: 0, average: null });
  });
});
