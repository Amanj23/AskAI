import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';

import mod from './m27-quotes.ts';

let store: Store;
let ctx: HandlerContext<Store>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any
const advance = (ms: number): void => (store.clock as unknown as { advance(ms: number): void }).advance(ms);

const DAY = 86_400_000;
let contactId: string;
const inDays = (n: number): string => new Date(store.clock.now().getTime() + n * DAY).toISOString();
const line = (description: string, quantity: number, unitAmountMinor: number): object => ({ description, quantity, unitAmountMinor });

beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
  contactId = store.c('contacts').all().find((c) => c.email && !c.archived)!.id;
});

describe('M27 Quotes', () => {
  it('recording acceptance on a quote already accepted reports the same state, which the executor treats as unchanged', async () => {
    const q = store.c('quotes').all().find((x) => x.status === 'accepted')!;
    await expect(run('M27.A09', { id: q.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION', details: { from: 'accepted', to: 'accepted' } });
    expect(store.c('quotes').require(q.id).status).toBe('accepted');
  });

  it('has the 10 catalog actions with exact names and risk tags', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Create quote', 'Get quote details', 'Search quotes', 'Add quote line item', 'Update quote line item', 'Set quote expiry',
      'Apply quote discount', 'Send quote for acceptance', 'Record quote acceptance', 'Convert accepted quote to invoice',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M27.A02': 'read', 'M27.A03': 'read', 'M27.A08': 'external', 'M27.A01': 'write', 'M27.A09': 'write', 'M27.A10': 'write' });
  });

  it('create: computes line totals, discount and total in minor units; numbers are sequential', async () => {
    const q = await run('M27.A01', { contactId, lineItems: [line('Setup', 1, 50_000), line('Seat', 3, 12_500)], discountMinor: 7_500, expiresAt: inDays(14) });
    expect(q).toMatchObject({ status: 'draft', subtotal: 87_500, discountMinor: 7_500, total: 80_000, currency: 'USD', sentAt: null, invoiceId: null });
    expect(q.lineItems.map((l: { id: string }) => l.id)).toEqual(['li_1', 'li_2']);
    const next = await run('M27.A01', { contactId });
    const n = (s: string): number => Number(s.split('-')[1]);
    expect(n(next.number)).toBe(n(q.number) + 1);
    expect(next).toMatchObject({ subtotal: 0, total: 0, lineItems: [] });
  });

  it('create: rejects fractional money, oversized discounts, past expiry, unknown contact and unknown product (store unchanged)', async () => {
    const before = store.c('quotes').count();
    expect(() => act('M27.A01').input.parse({ contactId, lineItems: [line('x', 1, 10.5)] })).toThrow();
    await expect(run('M27.A01', { contactId, lineItems: [line('x', 1, 1000)], discountMinor: 1001 })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M27.A01', { contactId, expiresAt: inDays(-1) })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M27.A01', { contactId: 'con_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(run('M27.A01', { contactId, lineItems: [{ productId: 'prd_9999', quantity: 1 }] })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(run('M27.A01', { contactId, lineItems: [{ quantity: 1, unitAmountMinor: 5 }] })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(store.c('quotes').count()).toBe(before);
  });

  it('lines can come from a product default price (currency must match)', async () => {
    const price = store.c('prices').all().find((p) => p.interval === 'one_time' && !p.archived && p.currency === 'USD')!;
    const prod = store.c('products').require(price.productId);
    store.c('products').update(prod.id, { defaultPriceId: price.id });
    const q = await run('M27.A01', { contactId, lineItems: [{ productId: prod.id, quantity: 2 }] });
    expect(q.lineItems[0]).toMatchObject({ description: prod.name, unitAmountMinor: price.amountMinor, quantity: 2 });
    expect(q.total).toBe(2 * price.amountMinor);
    await expect(run('M27.A01', { contactId, currency: 'INR', lineItems: [{ productId: prod.id, quantity: 1 }] })).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('search: statuses, contacts, totals, expiry window and pastExpiry', async () => {
    const a = await run('M27.A01', { contactId, lineItems: [line('x', 1, 1_000)], expiresAt: inDays(5) });
    const found = await run('M27.A03', { contactIds: [contactId], statuses: ['draft'], minTotal: 1_000, maxTotal: 1_000 });
    expect(found.items.map((x: { id: string }) => x.id)).toEqual([a.id]);
    const sentLapsed = store.c('quotes').all().find((q) => q.status === 'sent')!;
    store.c('quotes').update(sentLapsed.id, { expiresAt: inDays(-2) });
    const lapsed = await run('M27.A03', { pastExpiry: true, limit: 200 });
    expect(lapsed.items.map((x: { id: string }) => x.id)).toContain(sentLapsed.id);
    expect(lapsed.items.every((x: { status: string }) => x.status === 'sent')).toBe(true);
  });

  it('line edits and discounts recompute totals and only work on drafts', async () => {
    const q = await run('M27.A01', { contactId, lineItems: [line('Seat', 2, 10_000)], discountMinor: 5_000 });
    const added = await run('M27.A04', { id: q.id, line: { description: 'Setup', quantity: 1, unitAmountMinor: 30_000 } });
    expect(added).toMatchObject({ subtotal: 50_000, total: 45_000 });
    expect(added.lineItems[1].id).toBe('li_2');
    const edited = await run('M27.A05', { id: q.id, lineItemId: 'li_1', quantity: 5 });
    expect(edited).toMatchObject({ subtotal: 80_000, total: 75_000 });
    await expect(run('M27.A05', { id: q.id, lineItemId: 'li_9', quantity: 1 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(run('M27.A05', { id: q.id, lineItemId: 'li_1' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M27.A05', { id: q.id, lineItemId: 'li_1', unitAmountMinor: 0 })).resolves.toMatchObject({ subtotal: 30_000, total: 25_000 });
    await expect(run('M27.A05', { id: q.id, lineItemId: 'li_2', unitAmountMinor: 1_000 })).rejects.toMatchObject({ code: 'VALIDATION' }); // discount 5000 > subtotal 1000
    expect(store.c('quotes').require(q.id).subtotal).toBe(30_000);
    expect(await run('M27.A07', { id: q.id, discountPercent: 10 })).toMatchObject({ discountMinor: 3_000, total: 27_000 });
    expect(await run('M27.A07', { id: q.id, discountMinor: 0 })).toMatchObject({ total: 30_000 });
    await expect(run('M27.A07', { id: q.id, discountMinor: 30_001 })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(() => act('M27.A07').input.parse({ id: q.id })).toThrow();
    expect(() => act('M27.A07').input.parse({ id: q.id, discountMinor: 1, discountPercent: 1 })).toThrow();
    await run('M27.A08', { id: q.id });
    await expect(run('M27.A04', { id: q.id, line: { description: 'late', quantity: 1, unitAmountMinor: 1 } })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M27.A05', { id: q.id, lineItemId: 'li_1', quantity: 1 })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M27.A07', { id: q.id, discountMinor: 1 })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('expiry: future only, can be cleared, an expired quote is reopened by a new expiry', async () => {
    const q = await run('M27.A01', { contactId, lineItems: [line('x', 1, 100)] });
    expect(await run('M27.A06', { id: q.id, expiresAt: inDays(10) })).toMatchObject({ expiresAt: inDays(10) });
    await expect(run('M27.A06', { id: q.id, expiresAt: inDays(-1) })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect((await run('M27.A06', { id: q.id, expiresAt: null })).expiresAt).toBeNull();
    const expired = store.c('quotes').all().find((x) => x.status === 'expired')!;
    await expect(run('M27.A06', { id: expired.id, expiresAt: null })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(await run('M27.A06', { id: expired.id, expiresAt: inDays(7) })).toMatchObject({ status: 'sent' });
    const accepted = store.c('quotes').all().find((x) => x.status === 'accepted')!;
    await expect(run('M27.A06', { id: accepted.id, expiresAt: inDays(7) })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('send: needs lines, an unexpired date and an email; writes an email + outbox item and stamps sentAt', async () => {
    const empty = await run('M27.A01', { contactId });
    await expect(run('M27.A08', { id: empty.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const q = await run('M27.A01', { contactId, lineItems: [line('x', 1, 100)], expiresAt: inDays(1) });
    advance(2 * DAY);
    await expect(run('M27.A08', { id: q.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' }); // expired while a draft
    await run('M27.A06', { id: q.id, expiresAt: inDays(5) });
    const nobody = store.c('contacts').insert({ ...store.c('contacts').require(contactId), id: undefined, email: null } as never);
    const noMail = await run('M27.A01', { contactId: nobody.id, lineItems: [line('x', 1, 100)] });
    await expect(run('M27.A08', { id: noMail.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const mails = store.c('emailMessages').count();
    const outbox = store.c('outbox').count();
    const sent = await run('M27.A08', { id: q.id });
    expect(sent).toMatchObject({ status: 'sent', sentAt: store.clock.now().toISOString() });
    expect(store.c('emailMessages').count()).toBe(mails + 1);
    expect(store.c('outbox').count()).toBe(outbox + 1);
    const mail = store.c('emailMessages').all().at(-1)!;
    expect(mail).toMatchObject({ direction: 'outbound', status: 'sent', relatedEntity: { entity: 'quotes', id: q.id }, contactId });
    await expect(run('M27.A08', { id: q.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
  });

  it('send honours the idempotency key: a retry returns the quote without a second email', async () => {
    const q = await run('M27.A01', { contactId, lineItems: [line('x', 1, 100)] });
    ctx = { ...ctx, idempotencyKey: 'turn1:s1:0' };
    await run('M27.A08', { id: q.id });
    const mails = store.c('emailMessages').count();
    expect(await run('M27.A08', { id: q.id })).toMatchObject({ id: q.id, status: 'sent' });
    expect(store.c('emailMessages').count()).toBe(mails);
  });

  it('acceptance: only sent and unexpired quotes', async () => {
    const q = await run('M27.A01', { contactId, lineItems: [line('x', 1, 100)], expiresAt: inDays(3) });
    await expect(run('M27.A09', { id: q.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' }); // still draft
    await run('M27.A08', { id: q.id });
    advance(4 * DAY);
    await expect(run('M27.A09', { id: q.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' }); // sent but past its expiry date
    expect(store.c('quotes').require(q.id).status).toBe('sent');
    await run('M27.A06', { id: q.id, expiresAt: inDays(3) });
    expect(await run('M27.A09', { id: q.id })).toMatchObject({ status: 'accepted', acceptedAt: store.clock.now().toISOString() });
    await expect(run('M27.A09', { id: q.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    const expired = store.c('quotes').all().find((x) => x.status === 'expired')!;
    await expect(run('M27.A09', { id: expired.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const declined = store.c('quotes').all().find((x) => x.status === 'declined');
    if (declined) await expect(run('M27.A09', { id: declined.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
  });

  it('convert: accepted quote becomes a draft invoice with the same lines, discount and quoteId; the quote is marked converted', async () => {
    const q = await run('M27.A01', { contactId, currency: 'INR', lineItems: [line('Seat', 3, 12_500), line('Setup', 1, 50_000)], discountMinor: 7_500 });
    await expect(run('M27.A10', { id: q.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    await run('M27.A08', { id: q.id });
    await expect(run('M27.A10', { id: q.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    await run('M27.A09', { id: q.id });
    const invoices = store.c('invoices').count();
    const inv = await run('M27.A10', { id: q.id });
    expect(inv).toMatchObject({
      status: 'draft', quoteId: q.id, contactId, currency: 'INR', subtotal: 87_500, discountMinor: 7_500, taxMinor: 0, total: 80_000, amountPaid: 0,
      dueDate: null, issuedAt: null,
    });
    expect(inv.lineItems).toEqual(q.lineItems);
    expect(store.c('invoices').count()).toBe(invoices + 1);
    expect(store.c('quotes').require(q.id)).toMatchObject({ status: 'converted', invoiceId: inv.id });
    await expect(run('M27.A10', { id: q.id })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('convert honours the idempotency key (retry returns the same invoice)', async () => {
    const q = await run('M27.A01', { contactId, lineItems: [line('x', 1, 100)] });
    await run('M27.A08', { id: q.id });
    await run('M27.A09', { id: q.id });
    ctx = { ...ctx, idempotencyKey: 'turn1:s2:0' };
    const a = await run('M27.A10', { id: q.id });
    const b = await run('M27.A10', { id: q.id });
    expect(b.id).toBe(a.id);
    expect(store.c('invoices').count((i) => i.quoteId === q.id)).toBe(1);
  });
});
