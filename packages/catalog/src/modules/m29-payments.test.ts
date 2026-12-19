import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';

import mod from './m29-payments.ts';

let store: Store;
let ctx: HandlerContext<Store>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any

let contactId: string;
/** A fresh issued invoice of 10 000 minor units, so balances are easy to reason about. */
const mkInvoice = (total = 10_000, over: Partial<{ contactId: string; currency: string; companyId: string | null }> = {}): { id: string; number: string } => {
  const inv = store.c('invoices').insert({
    number: `INV-T${store.c('invoices').count()}`, contactId: over.contactId ?? contactId, companyId: over.companyId ?? null, status: 'issued',
    lineItems: [{ id: 'li_1', productId: null, description: 'x', quantity: 1, unitAmountMinor: total }], subtotal: total, discountMinor: 0, taxMinor: 0, total,
    amountPaid: 0, currency: over.currency ?? 'USD', dueDate: '2027-01-30T00:00:00.000Z', issuedAt: '2026-12-10T00:00:00.000Z', paidAt: null, voidedAt: null, quoteId: null,
  });
  return inv;
};
const mkPayment = (amountMinor: number, over: Record<string, unknown> = {}): { id: string } => store.c('payments').insert({
  contactId, amountMinor, currency: 'USD', method: 'card', status: 'succeeded', failureReason: null, paymentRequestId: null, orderId: null, allocations: [],
  receiptNumber: null, paidAt: '2026-12-17T04:00:00.000Z', ...over,
} as never);

beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
  contactId = store.c('contacts').all().find((c) => c.email && !c.archived)!.id;
});

describe('M29 Payments', () => {
  it('has the 10 catalog actions with exact names and risk tags', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Create payment request', 'Get payment request', 'Cancel unpaid payment request', 'Record simulated payment', 'Get payment details',
      'Search payments', 'Allocate payment to invoice', 'Remove payment allocation', 'Generate payment receipt', 'Get payment failure details',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({
      'M29.A01': 'write', 'M29.A02': 'read', 'M29.A03': 'destructive', 'M29.A04': 'external', 'M29.A05': 'read', 'M29.A06': 'read',
      'M29.A07': 'write', 'M29.A08': 'destructive', 'M29.A09': 'write', 'M29.A10': 'read',
    });
  });

  describe('payment requests', () => {
    it('for an invoice: amount defaults to the balance, cannot exceed it, one pending request per invoice, issued invoices only', async () => {
      const inv = mkInvoice(10_000);
      store.c('invoices').update(inv.id, { amountPaid: 2_500 });
      const pr = await run('M29.A01', { invoiceId: inv.id });
      expect(pr).toMatchObject({ amountMinor: 7_500, currency: 'USD', status: 'pending', contactId, invoiceId: inv.id });
      await expect(run('M29.A01', { invoiceId: inv.id })).rejects.toMatchObject({ code: 'CONFLICT' });
      const other = mkInvoice(1_000);
      await expect(run('M29.A01', { invoiceId: other.id, amountMinor: 1_001 })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
      expect(await run('M29.A01', { invoiceId: other.id, amountMinor: 400 })).toMatchObject({ amountMinor: 400 });
      const paid = store.c('invoices').all().find((i) => i.status === 'paid')!;
      await expect(run('M29.A01', { invoiceId: paid.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    });

    it('free-standing requests need contact, amount and currency', async () => {
      expect(await run('M29.A01', { contactId, amountMinor: 5_000, currency: 'inr' })).toMatchObject({ invoiceId: null, currency: 'INR', amountMinor: 5_000 });
      await expect(run('M29.A01', { contactId })).rejects.toMatchObject({ code: 'VALIDATION' });
      await expect(run('M29.A01', {})).rejects.toMatchObject({ code: 'VALIDATION' });
      await expect(run('M29.A01', { contactId: 'con_9999', amountMinor: 1, currency: 'USD' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });

    it('cancel: pending only', async () => {
      const pr = await run('M29.A01', { contactId, amountMinor: 100, currency: 'USD' });
      expect(await run('M29.A03', { id: pr.id })).toMatchObject({ status: 'cancelled' });
      await expect(run('M29.A03', { id: pr.id })).rejects.toMatchObject({ code: 'CONFLICT' });
      const paid = store.c('paymentRequests').all().find((r) => r.status === 'paid')!;
      await expect(run('M29.A03', { id: paid.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
      const expired = store.c('paymentRequests').all().find((r) => r.status === 'expired')!;
      await expect(run('M29.A03', { id: expired.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    });
  });

  describe('record simulated payment', () => {
    it('against an invoice: succeeds, gets a receipt, allocates the balance, pays the invoice off, writes an outbox item', async () => {
      const inv = mkInvoice(10_000);
      const outbox = store.c('outbox').count();
      const p = await run('M29.A04', { invoiceId: inv.id, method: 'upi' });
      expect(p).toMatchObject({
        status: 'succeeded', amountMinor: 10_000, currency: 'USD', method: 'upi', contactId, allocations: [{ invoiceId: inv.id, amountMinor: 10_000 }],
        paidAt: store.clock.now().toISOString(), failureReason: null,
      });
      expect(p.receiptNumber).toMatch(/^RCT-\d+$/);
      expect(store.c('invoices').require(inv.id)).toMatchObject({ status: 'paid', amountPaid: 10_000, paidAt: store.clock.now().toISOString() });
      expect(store.c('outbox').count()).toBe(outbox + 1);
      expect(store.c('outbox').all().at(-1)).toMatchObject({ channel: 'payment', payload: { paymentId: p.id } });
      const max = Math.max(...store.c('payments').all().filter((x) => x.id !== p.id).map((x) => Number(x.receiptNumber?.split('-')[1] ?? 0)));
      expect(Number(p.receiptNumber.split('-')[1])).toBe(max + 1);
    });

    it('partial amount leaves the invoice issued with a balance; overpayment allocates only the balance', async () => {
      const inv = mkInvoice(10_000);
      const p1 = await run('M29.A04', { invoiceId: inv.id, method: 'card', amountMinor: 4_000 });
      expect(p1.allocations).toEqual([{ invoiceId: inv.id, amountMinor: 4_000 }]);
      expect(store.c('invoices').require(inv.id)).toMatchObject({ status: 'issued', amountPaid: 4_000 });
      const p2 = await run('M29.A04', { invoiceId: inv.id, method: 'card', amountMinor: 8_000 });
      expect(p2).toMatchObject({ amountMinor: 8_000, allocations: [{ invoiceId: inv.id, amountMinor: 6_000 }] });
      expect(store.c('invoices').require(inv.id)).toMatchObject({ status: 'paid', amountPaid: 10_000 });
      const unalloc = await run('M29.A06', { unallocated: true, contactIds: [contactId], limit: 200 });
      expect(unalloc.items.map((x: { id: string }) => x.id)).toContain(p2.id);
    });

    it('against a payment request: defaults amount and invoice, marks the request paid when covered', async () => {
      const inv = mkInvoice(5_000);
      const pr = await run('M29.A01', { invoiceId: inv.id });
      const p = await run('M29.A04', { paymentRequestId: pr.id, method: 'bank_transfer' });
      expect(p).toMatchObject({ amountMinor: 5_000, paymentRequestId: pr.id, allocations: [{ invoiceId: inv.id, amountMinor: 5_000 }] });
      expect(store.c('paymentRequests').require(pr.id).status).toBe('paid');
      await expect(run('M29.A04', { paymentRequestId: pr.id, method: 'card' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    });

    it('partial payment against a request keeps it pending; more than the request is refused', async () => {
      const pr = await run('M29.A01', { contactId, amountMinor: 1_000, currency: 'USD' });
      await expect(run('M29.A04', { paymentRequestId: pr.id, method: 'card', amountMinor: 1_001 })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
      await run('M29.A04', { paymentRequestId: pr.id, method: 'card', amountMinor: 400 });
      expect(store.c('paymentRequests').require(pr.id).status).toBe('pending');
    });

    it('failed outcome: no receipt, no allocation, request and invoice untouched; reason is kept', async () => {
      const inv = mkInvoice(5_000);
      const p = await run('M29.A04', { invoiceId: inv.id, method: 'card', outcome: 'failed', failureReason: 'card_declined' });
      expect(p).toMatchObject({ status: 'failed', failureReason: 'card_declined', receiptNumber: null, paidAt: null, allocations: [] });
      expect(store.c('invoices').require(inv.id)).toMatchObject({ status: 'issued', amountPaid: 0 });
    });

    it('validation: needs a target, matching currency and payer, an issued invoice with a balance; failures leave the store unchanged', async () => {
      const count = store.c('payments').count();
      await expect(run('M29.A04', { method: 'card' })).rejects.toMatchObject({ code: 'VALIDATION' });
      await expect(run('M29.A04', { method: 'card', contactId })).rejects.toMatchObject({ code: 'VALIDATION' });
      const inv = mkInvoice(1_000);
      await expect(run('M29.A04', { invoiceId: inv.id, method: 'card', currency: 'INR' })).rejects.toMatchObject({ code: 'VALIDATION' });
      const stranger = store.c('contacts').all().find((c) => c.id !== contactId && c.companyId === null)!;
      await expect(run('M29.A04', { invoiceId: inv.id, contactId: stranger.id, method: 'card' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
      const paid = store.c('invoices').all().find((i) => i.status === 'paid')!;
      await expect(run('M29.A04', { invoiceId: paid.id, method: 'card' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
      await expect(run('M29.A04', { invoiceId: 'inv_9999', method: 'card' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(store.c('payments').count()).toBe(count);
    });

    it('a colleague from the same company may pay the invoice', async () => {
      const byCompany = new Map<string, string[]>();
      for (const c of store.c('contacts').all()) if (c.companyId) byCompany.set(c.companyId, [...(byCompany.get(c.companyId) ?? []), c.id]);
      const [companyId, ids] = [...byCompany.entries()].find(([, v]) => v.length >= 2)!;
      const inv = mkInvoice(1_000, { contactId: ids[0]!, companyId });
      const p = await run('M29.A04', { invoiceId: inv.id, contactId: ids[1], method: 'card' });
      expect(p.contactId).toBe(ids[1]);
      expect(store.c('invoices').require(inv.id).status).toBe('paid');
    });

    it('honours the idempotency key', async () => {
      const inv = mkInvoice(1_000);
      ctx = { ...ctx, idempotencyKey: 'turn1:s1:0' };
      const a = await run('M29.A04', { invoiceId: inv.id, method: 'card' });
      const b = await run('M29.A04', { invoiceId: inv.id, method: 'card' });
      expect(b.id).toBe(a.id);
      expect(store.c('payments').count((p) => p.allocations.some((x) => x.invoiceId === inv.id))).toBe(1);
    });
  });

  describe('allocation', () => {
    it('allocates up to the invoice balance and payment amount; the invoice becomes paid only when fully allocated', async () => {
      const inv = mkInvoice(10_000);
      const p = mkPayment(6_000);
      const r1 = await run('M29.A07', { paymentId: p.id, invoiceId: inv.id });
      expect(r1.allocations).toEqual([{ invoiceId: inv.id, amountMinor: 6_000 }]);
      expect(r1.invoice).toMatchObject({ status: 'issued', amountPaid: 6_000, balanceMinor: 4_000 });
      const p2 = mkPayment(9_000);
      const r2 = await run('M29.A07', { paymentId: p2.id, invoiceId: inv.id });
      expect(r2.allocations).toEqual([{ invoiceId: inv.id, amountMinor: 4_000 }]); // capped at the balance
      expect(r2.invoice).toMatchObject({ status: 'paid', amountPaid: 10_000, balanceMinor: 0 });
      expect(store.c('invoices').require(inv.id).paidAt).toBe(store.clock.now().toISOString());
    });

    it('explicit amounts cannot exceed the payment amount or the invoice balance (store unchanged)', async () => {
      const inv = mkInvoice(10_000);
      const p = mkPayment(3_000);
      await expect(run('M29.A07', { paymentId: p.id, invoiceId: inv.id, amountMinor: 3_001 })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
      const big = mkPayment(50_000);
      await expect(run('M29.A07', { paymentId: big.id, invoiceId: inv.id, amountMinor: 10_001 })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
      await run('M29.A07', { paymentId: p.id, invoiceId: inv.id, amountMinor: 2_000 });
      await expect(run('M29.A07', { paymentId: p.id, invoiceId: inv.id, amountMinor: 1_001 })).rejects.toMatchObject({ code: 'GUARD_FAILED' }); // only 1000 unallocated left
      expect(store.c('invoices').require(inv.id).amountPaid).toBe(2_000);
      expect(store.c('payments').require(p.id).allocations).toEqual([{ invoiceId: inv.id, amountMinor: 2_000 }]);
      await run('M29.A07', { paymentId: p.id, invoiceId: inv.id, amountMinor: 1_000 }); // merges into the existing allocation
      expect(store.c('payments').require(p.id).allocations).toEqual([{ invoiceId: inv.id, amountMinor: 3_000 }]);
      await expect(run('M29.A07', { paymentId: p.id, invoiceId: inv.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' }); // fully allocated: nothing to allocate
    });

    it('one payment can be split across two invoices', async () => {
      const a = mkInvoice(4_000);
      const b = mkInvoice(4_000);
      const p = mkPayment(6_000);
      await run('M29.A07', { paymentId: p.id, invoiceId: a.id });
      await run('M29.A07', { paymentId: p.id, invoiceId: b.id });
      expect(store.c('payments').require(p.id).allocations).toEqual([{ invoiceId: a.id, amountMinor: 4_000 }, { invoiceId: b.id, amountMinor: 2_000 }]);
      expect(store.c('invoices').require(a.id).status).toBe('paid');
      expect(store.c('invoices').require(b.id)).toMatchObject({ status: 'issued', amountPaid: 2_000 });
    });

    it('refuses failed payments, non-issued invoices, currency and payer mismatches', async () => {
      const inv = mkInvoice(1_000);
      const failed = mkPayment(1_000, { status: 'failed', failureReason: 'card_declined', paidAt: null });
      await expect(run('M29.A07', { paymentId: failed.id, invoiceId: inv.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
      const p = mkPayment(1_000);
      const draft = store.c('invoices').all().find((i) => i.status === 'draft')!;
      await expect(run('M29.A07', { paymentId: p.id, invoiceId: draft.id, amountMinor: 1 })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
      const voidInv = store.c('invoices').all().find((i) => i.status === 'void')!;
      await expect(run('M29.A07', { paymentId: p.id, invoiceId: voidInv.id, amountMinor: 1 })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
      const inr = mkInvoice(1_000, { currency: 'INR' });
      await expect(run('M29.A07', { paymentId: p.id, invoiceId: inr.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
      const stranger = store.c('contacts').all().find((c) => c.id !== contactId && c.companyId === null)!;
      const theirs = mkInvoice(1_000, { contactId: stranger.id });
      await expect(run('M29.A07', { paymentId: p.id, invoiceId: theirs.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
      await expect(run('M29.A07', { paymentId: 'pay_9999', invoiceId: inv.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(store.c('payments').require(p.id).allocations).toEqual([]);
    });

    it('removing an allocation reverses it: amountPaid drops and a paid invoice goes back to issued', async () => {
      const inv = mkInvoice(10_000);
      const p = mkPayment(10_000);
      await run('M29.A07', { paymentId: p.id, invoiceId: inv.id });
      expect(store.c('invoices').require(inv.id).status).toBe('paid');
      const partial = await run('M29.A08', { paymentId: p.id, invoiceId: inv.id, amountMinor: 2_500 });
      expect(partial.allocations).toEqual([{ invoiceId: inv.id, amountMinor: 7_500 }]);
      expect(partial.invoice).toMatchObject({ status: 'issued', amountPaid: 7_500, balanceMinor: 2_500 });
      expect(store.c('invoices').require(inv.id).paidAt).toBeNull();
      const all = await run('M29.A08', { paymentId: p.id, invoiceId: inv.id });
      expect(all.allocations).toEqual([]);
      expect(all.invoice).toMatchObject({ status: 'issued', amountPaid: 0 });
      expect(store.c('payments').require(p.id).amountMinor).toBe(10_000); // the payment itself stays
      await expect(run('M29.A08', { paymentId: p.id, invoiceId: inv.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });

    it('cannot remove more than is allocated; a seeded payment can be unapplied and re-applied', async () => {
      const seeded = store.c('payments').all().find((p) => p.status === 'succeeded' && p.allocations.length === 1 && store.c('invoices').require(p.allocations[0]!.invoiceId).status === 'paid')!;
      const alloc = seeded.allocations[0]!;
      await expect(run('M29.A08', { paymentId: seeded.id, invoiceId: alloc.invoiceId, amountMinor: alloc.amountMinor + 1 })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
      await run('M29.A08', { paymentId: seeded.id, invoiceId: alloc.invoiceId });
      expect(store.c('invoices').require(alloc.invoiceId)).toMatchObject({ status: 'issued', amountPaid: 0 });
      await run('M29.A07', { paymentId: seeded.id, invoiceId: alloc.invoiceId });
      expect(store.c('invoices').require(alloc.invoiceId)).toMatchObject({ status: 'paid', amountPaid: alloc.amountMinor });
    });
  });

  it('search: status, method, invoice allocation and unallocated filters', async () => {
    const failed = await run('M29.A06', { statuses: ['failed'], limit: 200 });
    expect(failed.total).toBe(store.c('payments').count((p) => p.status === 'failed'));
    const inv = mkInvoice(1_000);
    const p = await run('M29.A04', { invoiceId: inv.id, method: 'cash' });
    expect((await run('M29.A06', { invoiceId: inv.id })).items.map((x: { id: string }) => x.id)).toEqual([p.id]);
    expect((await run('M29.A06', { methods: ['cash'], contactIds: [contactId], minAmount: 1_000, maxAmount: 1_000 })).items.map((x: { id: string }) => x.id)).toEqual([p.id]);
    expect((await run('M29.A06', { query: p.receiptNumber })).items.map((x: { id: string }) => x.id)).toEqual([p.id]);
  });

  it('receipt: assigns a missing number once, lists settled invoices, refuses non-succeeded payments', async () => {
    const inv = mkInvoice(1_000);
    const p = mkPayment(1_000);
    await run('M29.A07', { paymentId: p.id, invoiceId: inv.id });
    const r = await run('M29.A09', { paymentId: p.id });
    expect(r).toMatchObject({ paymentId: p.id, amountMinor: 1_000, currency: 'USD', contactId, invoices: [{ invoiceId: inv.id, number: inv.number, amountMinor: 1_000 }] });
    expect(r.receiptNumber).toMatch(/^RCT-\d+$/);
    expect((await run('M29.A09', { paymentId: p.id })).receiptNumber).toBe(r.receiptNumber); // stable
    expect(store.c('payments').require(p.id).receiptNumber).toBe(r.receiptNumber);
    const failed = store.c('payments').all().find((x) => x.status === 'failed')!;
    await expect(run('M29.A09', { paymentId: failed.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('failure details: only for failed payments, with retry guidance', async () => {
    const failed = store.c('payments').all().find((x) => x.status === 'failed')!;
    const d = await run('M29.A10', { paymentId: failed.id });
    expect(d).toMatchObject({ paymentId: failed.id, failureReason: failed.failureReason, amountMinor: failed.amountMinor, contactId: failed.contactId });
    expect(typeof d.retryable).toBe('boolean');
    expect(d.suggestedAction.length).toBeGreaterThan(5);
    expect(await run('M29.A10', { paymentId: mkPayment(1, { status: 'failed', failureReason: 'expired_card', paidAt: null }).id })).toMatchObject({ retryable: false });
    expect(await run('M29.A10', { paymentId: mkPayment(1, { status: 'failed', failureReason: 'bank_timeout', paidAt: null }).id })).toMatchObject({ retryable: true });
    const ok = store.c('payments').all().find((x) => x.status === 'succeeded')!;
    await expect(run('M29.A10', { paymentId: ok.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('paying off an overdue invoice removes it from List overdue invoices', async () => {
    const overdue = store.c('invoices').all().find((i) => i.status === 'issued' && i.amountPaid === 0 && Date.parse(i.dueDate!) < store.clock.now().getTime())!;
    const list = async (): Promise<string[]> => {
      const a = (await import('./m28-invoices.ts')).default.actions.find((x) => x.id === 'M28.A10')!;
      return (await a.handler(a.input.parse({ limit: 200 }), ctx)).items.map((i: { id: string }) => i.id);
    };
    expect(await list()).toContain(overdue.id);
    await run('M29.A04', { invoiceId: overdue.id, method: 'card' });
    expect(await list()).not.toContain(overdue.id);
  });
});
