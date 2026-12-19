import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';

import mod from './m30-subscriptions.ts';

let store: Store;
let ctx: HandlerContext<Store>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any

const DAY = 86_400_000;
let contactId: string;
let monthly: string; // price id: 4 900 USD cents / month, no trial
let trialPrice: string; // 10 000 / month, 14 day trial
let yearly: string;
let productId: string;

beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
  contactId = store.c('contacts').all().find((c) => !c.archived)!.id;
  productId = store.c('products').insert({
    name: 'Plan Product', description: '', sku: 'PLAN-T', inventory: 0, trackInventory: false, variants: [], taxCategory: null, defaultPriceId: null, archived: false,
  }).id;
  const mk = (label: string, amountMinor: number, interval: 'month' | 'year' | 'one_time', trialDays: number | null): string => store.c('prices').insert({
    productId, label, amountMinor, currency: 'USD', interval, trialDays, archived: false,
  }).id;
  monthly = mk('Monthly', 4_900, 'month', null);
  trialPrice = mk('Monthly with trial', 10_000, 'month', 14);
  yearly = mk('Yearly', 49_000, 'year', null);
});

describe('M30 Subscriptions', () => {
  it('has the 10 catalog actions with exact names and risk tags', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Create subscription', 'Get subscription details', 'Search subscriptions', 'Change subscription plan', 'Update subscription quantity',
      'Set subscription trial end', 'Pause subscription', 'Resume subscription', 'Cancel subscription', 'Preview next subscription invoice',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M30.A02': 'read', 'M30.A03': 'read', 'M30.A10': 'read', 'M30.A09': 'destructive', 'M30.A01': 'write', 'M30.A07': 'write', 'M30.A08': 'write' });
  });

  it('create: active with a one-month period, or trialing when the price has a trial', async () => {
    const now = store.clock.now();
    const s = await run('M30.A01', { contactId, priceId: monthly, quantity: 3 });
    expect(s).toMatchObject({ status: 'active', quantity: 3, trialEnd: null, cancelledAt: null, currentPeriodStart: now.toISOString() });
    expect(s.currentPeriodEnd).toBe('2027-01-17T04:30:00.000Z');
    const t = await run('M30.A01', { contactId, priceId: trialPrice });
    expect(t).toMatchObject({ status: 'trialing', quantity: 1, trialEnd: new Date(now.getTime() + 14 * DAY).toISOString() });
    expect(t.currentPeriodEnd).toBe(t.trialEnd);
    expect((await run('M30.A01', { contactId, priceId: yearly })).currentPeriodEnd).toBe('2027-12-17T04:30:00.000Z');
  });

  it('create: recurring, unarchived prices of live products only; no duplicate live subscription on the same price', async () => {
    const one = store.c('prices').insert({ productId, label: 'Once', amountMinor: 100, currency: 'USD', interval: 'one_time', trialDays: null, archived: false });
    await expect(run('M30.A01', { contactId, priceId: one.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    store.c('prices').update(yearly, { archived: true });
    await expect(run('M30.A01', { contactId, priceId: yearly })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await run('M30.A01', { contactId, priceId: monthly });
    await expect(run('M30.A01', { contactId, priceId: monthly })).rejects.toMatchObject({ code: 'CONFLICT' });
    const first = store.c('subscriptions').find((s) => s.contactId === contactId && s.priceId === monthly)[0]!;
    await run('M30.A09', { id: first.id });
    expect(await run('M30.A01', { contactId, priceId: monthly })).toMatchObject({ status: 'active' }); // allowed after cancelling
    await expect(run('M30.A01', { contactId: 'con_9999', priceId: monthly })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(run('M30.A01', { contactId, priceId: 'prc_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    store.c('products').update(productId, { archived: true });
    await expect(run('M30.A01', { contactId, priceId: trialPrice })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('search: statuses, product, renewal window and live', async () => {
    const s = await run('M30.A01', { contactId, priceId: monthly });
    const t = await run('M30.A01', { contactId, priceId: trialPrice });
    const ids = async (f: object): Promise<string[]> => (await run('M30.A03', { productId, ...f })).items.map((x: { id: string }) => x.id);
    expect(await ids({})).toEqual([t.id, s.id]); // sorted by period end (the trial ends first)
    expect(await ids({ statuses: ['trialing'] })).toEqual([t.id]);
    expect(await ids({ renewsFrom: '2027-01-01T00:00:00Z', renewsTo: '2027-01-31T00:00:00Z' })).toEqual([s.id]);
    expect(await ids({ trialEndsTo: '2027-01-31T00:00:00Z' })).toEqual([t.id]);
    await run('M30.A09', { id: s.id });
    expect(await ids({ live: true })).toEqual([t.id]);
    expect((await run('M30.A03', { statuses: ['cancelled'], limit: 200 })).total).toBe(store.c('subscriptions').count((x) => x.status === 'cancelled'));
  });

  it('change plan: active or trialing only, same interval and currency, recurring, different price; period is kept', async () => {
    const s = await run('M30.A01', { contactId, priceId: monthly });
    const premium = store.c('prices').insert({ productId, label: 'Premium', amountMinor: 9_900, currency: 'USD', interval: 'month', trialDays: null, archived: false }).id;
    const moved = await run('M30.A04', { id: s.id, priceId: premium });
    expect(moved).toMatchObject({ priceId: premium, currentPeriodEnd: s.currentPeriodEnd, status: 'active' });
    await expect(run('M30.A04', { id: s.id, priceId: premium })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M30.A04', { id: s.id, priceId: yearly })).rejects.toMatchObject({ code: 'GUARD_FAILED' }); // interval
    const inr = store.c('prices').insert({ productId, label: 'INR', amountMinor: 100, currency: 'INR', interval: 'month', trialDays: null, archived: false }).id;
    await expect(run('M30.A04', { id: s.id, priceId: inr })).rejects.toMatchObject({ code: 'GUARD_FAILED' }); // currency
    store.c('prices').update(trialPrice, { archived: true });
    await expect(run('M30.A04', { id: s.id, priceId: trialPrice })).rejects.toMatchObject({ code: 'GUARD_FAILED' }); // archived
    await expect(run('M30.A04', { id: s.id, priceId: 'prc_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await run('M30.A07', { id: s.id });
    await expect(run('M30.A04', { id: s.id, priceId: monthly })).rejects.toMatchObject({ code: 'GUARD_FAILED' }); // paused
    expect(store.c('subscriptions').require(s.id).priceId).toBe(premium);
  });

  it('quantity: positive integers on non-cancelled subscriptions; unchanged quantity is a CONFLICT', async () => {
    const s = await run('M30.A01', { contactId, priceId: monthly, quantity: 2 });
    expect(await run('M30.A05', { id: s.id, quantity: 7 })).toMatchObject({ quantity: 7 });
    await expect(run('M30.A05', { id: s.id, quantity: 7 })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(() => act('M30.A05').input.parse({ id: s.id, quantity: 0 })).toThrow();
    expect(() => act('M30.A05').input.parse({ id: s.id, quantity: 1.5 })).toThrow();
    await run('M30.A07', { id: s.id });
    expect(await run('M30.A05', { id: s.id, quantity: 3 })).toMatchObject({ quantity: 3, status: 'paused' });
    await run('M30.A09', { id: s.id });
    await expect(run('M30.A05', { id: s.id, quantity: 4 })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('trial end: trialing only, future only; extending past the period extends the period', async () => {
    const t = await run('M30.A01', { contactId, priceId: trialPrice });
    const later = new Date(store.clock.now().getTime() + 30 * DAY).toISOString();
    expect(await run('M30.A06', { id: t.id, trialEnd: later })).toMatchObject({ trialEnd: later, currentPeriodEnd: later, status: 'trialing' });
    const sooner = new Date(store.clock.now().getTime() + 3 * DAY).toISOString();
    expect(await run('M30.A06', { id: t.id, trialEnd: sooner })).toMatchObject({ trialEnd: sooner, currentPeriodEnd: later });
    await expect(run('M30.A06', { id: t.id, trialEnd: '2026-12-01T00:00:00Z' })).rejects.toMatchObject({ code: 'VALIDATION' });
    const active = await run('M30.A01', { contactId, priceId: monthly });
    await expect(run('M30.A06', { id: active.id, trialEnd: later })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('pause / resume / cancel state rules', async () => {
    const s = await run('M30.A01', { contactId, priceId: monthly });
    await expect(run('M30.A08', { id: s.id })).rejects.toMatchObject({ code: 'CONFLICT' }); // resume an already active one
    expect(await run('M30.A07', { id: s.id })).toMatchObject({ status: 'paused' });
    await expect(run('M30.A07', { id: s.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    // the clock is frozen; move it so resume visibly restarts the period
    (store.clock as unknown as { advance(ms: number): void }).advance(10 * DAY);
    const resumed = await run('M30.A08', { id: s.id });
    expect(resumed).toMatchObject({ status: 'active', currentPeriodStart: store.clock.now().toISOString() });
    expect(Date.parse(resumed.currentPeriodEnd)).toBeGreaterThan(store.clock.now().getTime());
    const t = await run('M30.A01', { contactId, priceId: trialPrice });
    await expect(run('M30.A07', { id: t.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' }); // cannot pause a trial
    const pastDue = store.c('subscriptions').all().find((x) => x.status === 'past_due')!;
    await expect(run('M30.A07', { id: pastDue.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    const cancelled = await run('M30.A09', { id: s.id });
    expect(cancelled).toMatchObject({ status: 'cancelled', cancelledAt: store.clock.now().toISOString() });
    await expect(run('M30.A09', { id: s.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M30.A08', { id: s.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    await expect(run('M30.A07', { id: s.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
  });

  it('cancel works from trialing, paused and past due as well', async () => {
    const t = await run('M30.A01', { contactId, priceId: trialPrice });
    expect((await run('M30.A09', { id: t.id })).status).toBe('cancelled');
    for (const status of ['paused', 'past_due'] as const) {
      const sub = store.c('subscriptions').all().find((x) => x.status === status)!;
      expect((await run('M30.A09', { id: sub.id })).status).toBe('cancelled');
    }
  });

  describe('preview next invoice', () => {
    it('amount = price x quantity, billed at the end of the current period', async () => {
      const s = await run('M30.A01', { contactId, priceId: monthly, quantity: 3 });
      const p = await run('M30.A10', { id: s.id });
      expect(p).toMatchObject({
        subscriptionId: s.id, willInvoice: true, reason: null, amountMinor: 14_700, unitAmountMinor: 4_900, quantity: 3, currency: 'USD',
        billingDate: s.currentPeriodEnd, periodStart: s.currentPeriodEnd, periodEnd: '2027-02-17T04:30:00.000Z',
      });
      await run('M30.A05', { id: s.id, quantity: 10 });
      expect((await run('M30.A10', { id: s.id })).amountMinor).toBe(49_000);
      await run('M30.A04', { id: s.id, priceId: store.c('prices').insert({ productId, label: 'P', amountMinor: 1_000, currency: 'USD', interval: 'month', trialDays: null, archived: false }).id });
      expect((await run('M30.A10', { id: s.id })).amountMinor).toBe(10_000);
    });

    it('while trialing the first charge is at the trial end; paused and cancelled subscriptions do not invoice', async () => {
      const t = await run('M30.A01', { contactId, priceId: trialPrice, quantity: 2 });
      expect(await run('M30.A10', { id: t.id })).toMatchObject({ willInvoice: true, amountMinor: 20_000, billingDate: t.trialEnd });
      const s = await run('M30.A01', { contactId, priceId: monthly });
      await run('M30.A07', { id: s.id });
      expect(await run('M30.A10', { id: s.id })).toMatchObject({ willInvoice: false, amountMinor: 0, billingDate: null, reason: 'Subscription is paused' });
      await run('M30.A09', { id: s.id });
      expect(await run('M30.A10', { id: s.id })).toMatchObject({ willInvoice: false, amountMinor: 0, reason: 'Subscription is cancelled' });
    });

    it('creates nothing', async () => {
      const s = await run('M30.A01', { contactId, priceId: monthly });
      const counts = [store.c('invoices').count(), store.c('subscriptions').count(), store.audit.length];
      await run('M30.A10', { id: s.id });
      expect([store.c('invoices').count(), store.c('subscriptions').count(), store.audit.length]).toEqual(counts);
      await expect(run('M30.A10', { id: 'sub_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });
  });
});
