import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';

import mod from './m28-invoices.ts';

let store: Store;
let ctx: HandlerContext<Store>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any
const advance = (ms: number): void => (store.clock as unknown as { advance(ms: number): void }).advance(ms);

const DAY = 86_400_000;
let contactId: string;
const line = (description: string, quantity: number, unitAmountMinor: number): object => ({ description, quantity, unitAmountMinor });
const inDays = (n: number): string => new Date(store.clock.now().getTime() + n * DAY).toISOString();

beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
  contactId = store.c('contacts').all().find((c) => c.email && !c.archived)!.id;
});

describe('M28 Invoices', () => {
  it('has the 10 catalog actions with exact names and D-12 risk tags', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Create invoice', 'Get invoice details', 'Search invoices', 'Add invoice line item', 'Update draft invoice', 'Set invoice due date',
      'Issue invoice', 'Send invoice reminder', 'Void unpaid invoice', 'List overdue invoices',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({
      'M28.A01': 'write', 'M28.A02': 'read', 'M28.A03': 'read', 'M28.A07': 'external', 'M28.A08': 'external', 'M28.A09': 'destructive', 'M28.A10': 'read',
    });
  });

  it('create: total = subtotal - discount + tax, all integer minor units', async () => {
    const inv = await run('M28.A01', { contactId, lineItems: [line('Seat', 3, 10_000), line('Setup', 1, 5_000)], discountMinor: 5_000, taxRatePercent: 18 });
    expect(inv).toMatchObject({ status: 'draft', subtotal: 35_000, discountMinor: 5_000, taxMinor: 5_400, total: 35_400, amountPaid: 0, dueDate: null, issuedAt: null, quoteId: null });
    const odd = await run('M28.A01', { contactId, lineItems: [line('x', 1, 333)], taxRatePercent: 7.5 });
    expect(odd.taxMinor).toBe(25); // round(24.975)
    expect(Number.isInteger(odd.total)).toBe(true);
    await expect(run('M28.A01', { contactId, lineItems: [line('x', 1, 100)], discountMinor: 101 })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(() => act('M28.A01').input.parse({ contactId, lineItems: [line('x', 1, 1.5)] })).toThrow();
  });

  it('create: sequential numbers continue after the seeded ones', async () => {
    const max = Math.max(...store.c('invoices').all().map((i) => Number(i.number.split('-')[1])));
    expect((await run('M28.A01', { contactId })).number).toBe(`INV-${max + 1}`);
  });

  it('draft edits: add line keeps the effective tax rate; update replaces lines / discount / tax rate / due date', async () => {
    const inv = await run('M28.A01', { contactId, lineItems: [line('Seat', 2, 10_000)], taxRatePercent: 10 });
    expect(inv).toMatchObject({ subtotal: 20_000, taxMinor: 2_000, total: 22_000 });
    const more = await run('M28.A04', { id: inv.id, line: { description: 'Setup', quantity: 1, unitAmountMinor: 10_000 } });
    expect(more).toMatchObject({ subtotal: 30_000, taxMinor: 3_000, total: 33_000 });
    const upd = await run('M28.A05', { id: inv.id, discountMinor: 3_000 });
    expect(upd).toMatchObject({ subtotal: 30_000, discountMinor: 3_000, taxMinor: 2_700, total: 29_700 });
    const re = await run('M28.A05', { id: inv.id, lineItems: [line('Only', 1, 1_000)], taxRatePercent: 0, discountMinor: 0, dueDate: inDays(10) });
    expect(re).toMatchObject({ subtotal: 1_000, taxMinor: 0, total: 1_000, dueDate: inDays(10) });
    expect(re.lineItems.map((l: { description: string }) => l.description)).toEqual(['Only']);
    await expect(run('M28.A05', { id: inv.id })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M28.A05', { id: inv.id, discountMinor: 5_000 })).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('only drafts can be updated or get new lines', async () => {
    for (const status of ['issued', 'paid', 'void'] as const) {
      const inv = store.c('invoices').all().find((i) => i.status === status)!;
      await expect(run('M28.A05', { id: inv.id, discountMinor: 0 })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
      await expect(run('M28.A04', { id: inv.id, line: { description: 'x', quantity: 1, unitAmountMinor: 1 } })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    }
  });

  it('set due date: draft or issued only, not before the issue date, cannot be cleared once issued', async () => {
    const issued = store.c('invoices').all().find((i) => i.status === 'issued' && i.amountPaid === 0)!;
    expect(await run('M28.A06', { id: issued.id, dueDate: inDays(20) })).toMatchObject({ dueDate: inDays(20) });
    await expect(run('M28.A06', { id: issued.id, dueDate: null })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M28.A06', { id: issued.id, dueDate: '2000-01-01T00:00:00Z' })).rejects.toMatchObject({ code: 'VALIDATION' });
    const paid = store.c('invoices').all().find((i) => i.status === 'paid')!;
    await expect(run('M28.A06', { id: paid.id, dueDate: inDays(5) })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const draft = await run('M28.A01', { contactId });
    expect((await run('M28.A06', { id: draft.id, dueDate: null })).dueDate).toBeNull();
  });

  it('issue: draft with at least one line only; defaults to net 30; stamps issuedAt; writes an outbox item', async () => {
    const empty = await run('M28.A01', { contactId });
    await expect(run('M28.A07', { id: empty.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(store.c('invoices').require(empty.id).status).toBe('draft');
    const inv = await run('M28.A01', { contactId, lineItems: [line('x', 1, 1_000)] });
    const outbox = store.c('outbox').count();
    const issued = await run('M28.A07', { id: inv.id });
    expect(issued).toMatchObject({ status: 'issued', issuedAt: store.clock.now().toISOString(), dueDate: inDays(30) });
    expect(store.c('outbox').count()).toBe(outbox + 1);
    await expect(run('M28.A07', { id: inv.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    const paid = store.c('invoices').all().find((i) => i.status === 'paid')!;
    await expect(run('M28.A07', { id: paid.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
  });

  it('issue keeps a preset due date, accepts an explicit one, and refuses a past one', async () => {
    const a = await run('M28.A01', { contactId, lineItems: [line('x', 1, 1)], dueDate: inDays(7) });
    expect((await run('M28.A07', { id: a.id })).dueDate).toBe(inDays(7));
    const b = await run('M28.A01', { contactId, lineItems: [line('x', 1, 1)], dueDate: inDays(7) });
    expect((await run('M28.A07', { id: b.id, dueDate: inDays(2) })).dueDate).toBe(inDays(2));
    const c = await run('M28.A01', { contactId, lineItems: [line('x', 1, 1)] });
    await expect(run('M28.A07', { id: c.id, dueDate: inDays(-3) })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(store.c('invoices').require(c.id).status).toBe('draft');
  });

  it('reminder: writes an outbound invoice_reminder email linked to the invoice with status sent, plus an outbox item', async () => {
    const [od] = (await run('M28.A10', { limit: 1 })).items;
    const mails = store.c('emailMessages').count();
    const outbox = store.c('outbox').count();
    const msg = await run('M28.A08', { id: od.id, note: 'Thanks!' });
    expect(msg).toMatchObject({
      direction: 'outbound', purpose: 'invoice_reminder', status: 'sent', relatedEntity: { entity: 'invoices', id: od.id }, contactId: od.contactId,
      sentAt: store.clock.now().toISOString(), conversationId: null,
    });
    expect(msg.body).toContain('Thanks!');
    expect(msg.subject).toContain(od.number);
    expect(store.c('emailMessages').count()).toBe(mails + 1);
    expect(store.c('outbox').count()).toBe(outbox + 1);
    const ob = store.c('outbox').all().at(-1)!;
    expect(ob).toMatchObject({ channel: 'email', status: 'delivered', payload: { messageId: msg.id } });
    expect(msg.to).toBe(store.c('contacts').require(od.contactId).email);
  });

  it('reminder: not for drafts, paid or void invoices; needs an email; leaves the store unchanged when refused; honours the idempotency key', async () => {
    const mails = store.c('emailMessages').count();
    for (const status of ['draft', 'paid', 'void'] as const) {
      const inv = store.c('invoices').all().find((i) => i.status === status)!;
      await expect(run('M28.A08', { id: inv.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    }
    const [od] = (await run('M28.A10', { limit: 1 })).items;
    store.c('contacts').update(od.contactId, { email: null });
    await expect(run('M28.A08', { id: od.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(store.c('emailMessages').count()).toBe(mails);
    store.c('contacts').update(od.contactId, { email: 'pay@acme-demo.test' });
    ctx = { ...ctx, idempotencyKey: 'turn1:s1:0' };
    const a = await run('M28.A08', { id: od.id });
    const b = await run('M28.A08', { id: od.id });
    expect(b.id).toBe(a.id);
    expect(store.c('emailMessages').count()).toBe(mails + 1);
  });

  it('reminder: refused for a contact who unsubscribed or turned email off, like M13 Send email; nothing is sent', async () => {
    const [od] = (await run('M28.A10', { limit: 1 })).items;
    const c = store.c('contacts').require(od.contactId);
    const mails = store.c('emailMessages').count();
    const outbox = store.outbox.count();
    store.c('contacts').update(c.id, { communicationPreferences: { ...c.communicationPreferences, emailUnsubscribedAt: inDays(-3) } });
    await expect(run('M28.A08', { id: od.id })).rejects.toMatchObject({ code: 'GUARD_FAILED', message: expect.stringContaining('unsubscribed') });
    store.c('contacts').update(c.id, { communicationPreferences: { ...c.communicationPreferences, emailUnsubscribedAt: null, email: false } });
    await expect(run('M28.A08', { id: od.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(store.c('emailMessages').count()).toBe(mails);
    expect(store.outbox.count()).toBe(outbox);
  });

  it('reminder subject differs before the due date (not yet overdue)', async () => {
    const upcoming = store.c('invoices').all().find((i) => i.status === 'issued' && i.amountPaid === 0 && Date.parse(i.dueDate!) > store.clock.now().getTime())!;
    const msg = await run('M28.A08', { id: upcoming.id });
    expect(msg.subject).toContain('is due');
    expect(msg.subject).not.toContain('overdue');
  });

  it('void: only drafts or issued invoices with nothing paid; cancels pending payment requests', async () => {
    const issued = store.c('invoices').all().find((i) => i.status === 'issued' && i.amountPaid === 0 && !store.c('paymentRequests').count((r) => r.invoiceId === i.id))!;
    const pr = store.c('paymentRequests').insert({
      contactId: issued.contactId, invoiceId: issued.id, amountMinor: issued.total, currency: issued.currency, status: 'pending', dueAt: null,
    });
    expect(await run('M28.A09', { id: issued.id })).toMatchObject({ status: 'void', voidedAt: store.clock.now().toISOString() });
    expect(store.c('paymentRequests').require(pr.id).status).toBe('cancelled');
    await expect(run('M28.A09', { id: issued.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    const partial = store.c('invoices').all().find((i) => i.status === 'issued' && i.amountPaid > 0)!;
    await expect(run('M28.A09', { id: partial.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(store.c('invoices').require(partial.id).status).toBe('issued');
    const paid = store.c('invoices').all().find((i) => i.status === 'paid')!;
    await expect(run('M28.A09', { id: paid.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    const draft = await run('M28.A01', { contactId });
    expect(await run('M28.A09', { id: draft.id })).toMatchObject({ status: 'void' });
  });

  it('search: hasBalance, overdue, status, contact and due window filters', async () => {
    const overdue = await run('M28.A03', { overdue: true, limit: 200 });
    const now = store.clock.now().getTime();
    const expected = store.c('invoices').all().filter((i) => i.status === 'issued' && i.total - i.amountPaid > 0 && Date.parse(i.dueDate!) < now);
    expect(overdue.total).toBe(expected.length);
    const bal = await run('M28.A03', { hasBalance: true, limit: 200 });
    expect(bal.total).toBe(store.c('invoices').count((i) => i.status === 'issued' && i.total > i.amountPaid));
    const one = expected[0]!;
    expect((await run('M28.A03', { contactIds: [one.contactId], statuses: ['issued'], dueTo: one.dueDate! })).items.map((x: { id: string }) => x.id)).toContain(one.id);
  });

  describe('List overdue invoices (cross-module contract M28.A10)', () => {
    it('returns issued invoices with a balance and dueDate before now, with daysOverdue, balanceMinor and paymentState', async () => {
      const r = await run('M28.A10', { limit: 200 });
      const now = store.clock.now().getTime();
      const expected = store.c('invoices').all().filter((i) => i.status === 'issued' && i.total - i.amountPaid > 0 && Date.parse(i.dueDate!) < now);
      expect(r.total).toBe(expected.length);
      expect(r.items.length).toBe(expected.length);
      for (const item of r.items) {
        const inv = store.c('invoices').require(item.id);
        expect(item.balanceMinor).toBe(inv.total - inv.amountPaid);
        expect(item.paymentState).toBe(inv.amountPaid > 0 ? 'partially_paid' : 'unpaid');
        expect(Number.isInteger(item.daysOverdue)).toBe(true);
        expect(item.daysOverdue).toBeGreaterThanOrEqual(0);
        expect(item.total).toBe(inv.total);
      }
      const days = r.items.map((i: { daysOverdue: number }) => i.daysOverdue);
      expect(days).toEqual([...days].sort((a: number, b: number) => b - a));
    });

    it('minDaysOverdue is inclusive (>=) and daysOverdue counts calendar days in the business zone', async () => {
      const day = 15;
      const all = await run('M28.A10', { limit: 200 });
      const atLeast = await run('M28.A10', { minDaysOverdue: day, limit: 200 });
      expect(atLeast.items.every((i: { daysOverdue: number }) => i.daysOverdue >= day)).toBe(true);
      expect(atLeast.items.some((i: { daysOverdue: number }) => i.daysOverdue === day)).toBe(true); // boundary item is included
      expect(atLeast.total).toBe(all.items.filter((i: { daysOverdue: number }) => i.daysOverdue >= day).length);
      expect(atLeast.total).toBeLessThan(all.total);
    });

    it('daysOverdue uses local calendar days: due 23:30 IST yesterday is 1 day overdue at 10:00 IST today, though only 10.5h have passed', async () => {
      // now = 2026-12-17T10:00+05:30
      const inv = await run('M28.A01', { contactId, lineItems: [line('x', 1, 1_000)], dueDate: '2026-12-16T23:30:00+05:30' });
      store.c('invoices').update(inv.id, { status: 'issued', issuedAt: '2026-12-01T00:00:00.000Z' });
      const row = (await run('M28.A10', { contactId, minDaysOverdue: 0 })).items.find((i: { id: string }) => i.id === inv.id);
      expect(row.daysOverdue).toBe(1);
      store.c('invoices').update(inv.id, { dueDate: '2026-12-17T09:00:00+05:30' }); // earlier today
      expect((await run('M28.A10', { contactId })).items[0].daysOverdue).toBe(0);
      store.c('invoices').update(inv.id, { dueDate: '2026-12-17T11:00:00+05:30' }); // later today: not overdue yet
      expect((await run('M28.A10', { contactId })).total).toBe(0);
    });

    it('contactId filter; paid, void, draft and fully paid invoices are never listed; partially paid ones are', async () => {
      const partial = store.c('invoices').all().find((i) => i.status === 'issued' && i.amountPaid > 0 && Date.parse(i.dueDate!) < store.clock.now().getTime());
      if (partial) {
        const r = await run('M28.A10', { contactId: partial.contactId });
        expect(r.items.find((i: { id: string }) => i.id === partial.id)).toMatchObject({ paymentState: 'partially_paid', balanceMinor: partial.total - partial.amountPaid });
      }
      const one = (await run('M28.A10', { limit: 1 })).items[0];
      const mine = await run('M28.A10', { contactId: one.contactId, limit: 200 });
      expect(mine.items.every((i: { contactId: string }) => i.contactId === one.contactId)).toBe(true);
      const listed = new Set((await run('M28.A10', { limit: 200 })).items.map((i: { id: string }) => i.id));
      for (const inv of store.c('invoices').all()) if (inv.status !== 'issued') expect(listed.has(inv.id)).toBe(false);
      await expect(run('M28.A10', { contactId: 'con_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });

    it('moves with the injected clock', async () => {
      const before = await run('M28.A10', { limit: 200 });
      advance(10 * DAY);
      const after = await run('M28.A10', { limit: 200 });
      expect(after.total).toBeGreaterThanOrEqual(before.total);
      const id = before.items[0].id;
      expect(after.items.find((i: { id: string }) => i.id === id).daysOverdue).toBe(before.items[0].daysOverdue + 10);
    });

    it('paginates with limit and offset', async () => {
      const all = await run('M28.A10', { limit: 200 });
      const page = await run('M28.A10', { limit: 5, offset: 5 });
      expect(page.total).toBe(all.total);
      expect(page.items.map((i: { id: string }) => i.id)).toEqual(all.items.slice(5, 10).map((i: { id: string }) => i.id));
    });
  });
});
