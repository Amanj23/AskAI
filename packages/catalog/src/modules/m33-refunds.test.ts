import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';
import mod from '././m33-refunds.ts';

let store: Store;
let ctx: HandlerContext<Store>;
beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any
const nameList = (): string[] => mod.actions.map((a) => a.name);

const contact = (): string => store.c('contacts').all()[0]!.id;
const mkPayment = (amountMinor = 10000, status = 'succeeded'): { id: string } => store.c('payments').insert({
  contactId: contact(), amountMinor, currency: 'USD', method: 'card', status, failureReason: null, paymentRequestId: null, orderId: null,
  allocations: [], receiptNumber: null, paidAt: store.clock.now().toISOString(),
} as never);

describe('M33 Refunds', () => {
  it('has the 10 catalog actions with exact names and risk tags', () => {
    expect(nameList()).toEqual(['Create refund request', 'Get refund request', 'Search refund requests', 'Set refund reason', 'Set partial refund amount',
      'Check refundable balance', 'Approve refund request', 'Reject refund request', 'Execute simulated refund', 'Get refund execution status']);
    expect(act('M33.A09').risk).toBe('external');
    expect(act('M33.A06').risk).toBe('read');
  });

  it('refundable balance = payment - executed - approved; requested does not reserve', async () => {
    const p = mkPayment(10000);
    const r1 = await run('M33.A01', { paymentId: p.id, reason: 'dup', amountMinor: 4000 });
    await run('M33.A01', { paymentId: p.id, reason: 'other', amountMinor: 3000 });
    expect(await run('M33.A06', { paymentId: p.id })).toMatchObject({ refundableMinor: 10000, approvedMinor: 0 });
    await run('M33.A07', { id: r1.id });
    expect(await run('M33.A06', { paymentId: p.id })).toMatchObject({ refundableMinor: 6000, approvedMinor: 4000, executedMinor: 0 });
    await run('M33.A09', { id: r1.id });
    expect(await run('M33.A06', { paymentId: p.id })).toMatchObject({ refundableMinor: 6000, approvedMinor: 0, executedMinor: 4000 });
  });

  it('create/set amount cannot exceed the balance; default is the full balance; only succeeded payments', async () => {
    const p = mkPayment(5000);
    await expect(run('M33.A01', { paymentId: p.id, reason: 'x', amountMinor: 5001 })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const r = await run('M33.A01', { paymentId: p.id, reason: 'x' });
    expect(r).toMatchObject({ amountMinor: 5000, status: 'requested', currency: 'USD' });
    await expect(run('M33.A05', { id: r.id, amountMinor: 9000 })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect((await run('M33.A05', { id: r.id, amountMinor: 2500 })).amountMinor).toBe(2500);
    await expect(run('M33.A01', { paymentId: mkPayment(100, 'failed').id, reason: 'x' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M33.A01', { paymentId: 'pay_9999', reason: 'x' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('approve re-checks the balance; approve/reject only pending; execute only approved', async () => {
    const p = mkPayment(10000);
    const a = await run('M33.A01', { paymentId: p.id, reason: 'a', amountMinor: 7000 });
    const b = await run('M33.A01', { paymentId: p.id, reason: 'b', amountMinor: 7000 });
    await expect(run('M33.A09', { id: a.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    await run('M33.A07', { id: a.id });
    await expect(run('M33.A07', { id: b.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M33.A07', { id: a.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M33.A08', { id: a.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    await expect(run('M33.A04', { id: a.id, reason: 'late' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(await run('M33.A08', { id: b.id, note: 'too big' })).toMatchObject({ status: 'rejected' });
    await expect(run('M33.A05', { id: b.id, amountMinor: 1 })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('execute emits an outbox payment item and marks the payment refunded only when fully refunded', async () => {
    const p = mkPayment(10000);
    const a = await run('M33.A01', { paymentId: p.id, reason: 'a', amountMinor: 4000 });
    await run('M33.A07', { id: a.id });
    const outboxBefore = store.outbox.count();
    const ex = await run('M33.A09', { id: a.id });
    expect(ex).toMatchObject({ status: 'executed', executedAt: store.clock.now().toISOString() });
    expect(store.outbox.count()).toBe(outboxBefore + 1);
    expect(store.c('payments').require(p.id).status).toBe('succeeded');
    const b = await run('M33.A01', { paymentId: p.id, reason: 'rest' });
    expect(b.amountMinor).toBe(6000);
    await run('M33.A07', { id: b.id });
    await run('M33.A09', { id: b.id });
    expect(store.c('payments').require(p.id).status).toBe('refunded');
    await expect(run('M33.A01', { paymentId: p.id, reason: 'again' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(await run('M33.A10', { id: b.id })).toMatchObject({ executed: true, outboxStatus: 'delivered', paymentStatus: 'refunded', refundableMinor: 0 });
    expect(await run('M33.A10', { id: (await run('M33.A01', { paymentId: mkPayment(100).id, reason: 'z' })).id })).toMatchObject({ executed: false, outboxStatus: null });
  });

  it('search pending filter', async () => {
    const res = await run('M33.A03', { pending: true, limit: 200 });
    expect(res.total).toBe(store.c('refunds').count((r) => r.status === 'requested'));
  });
});
