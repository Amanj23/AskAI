import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';

import mod from './m26-prices.ts';

let store: Store;
let ctx: HandlerContext<Store>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any

let productId: string;
beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
  productId = store.c('products').insert({
    name: 'Fresh Product', description: '', sku: 'FRESH-1', inventory: 0, trackInventory: false, variants: [], taxCategory: null, defaultPriceId: null, archived: false,
  }).id;
});

describe('M26 Prices', () => {
  it('has the 10 catalog actions with exact names and risk tags', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Create product price', 'Get price details', 'List product prices', 'Update price label', 'Set price amount', 'Set price currency',
      'Set billing interval', 'Set trial period', 'Set default product price', 'Archive price',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M26.A02': 'read', 'M26.A03': 'read', 'M26.A10': 'destructive', 'M26.A01': 'write', 'M26.A05': 'write' });
  });

  it('create: amounts are integer minor units, currency upper-cased, trials only for recurring, product must be live', async () => {
    const p = await run('M26.A01', { productId, label: 'Monthly', amountMinor: 4900, currency: 'usd', interval: 'month', trialDays: 14 });
    expect(p).toMatchObject({ amountMinor: 4900, currency: 'USD', interval: 'month', trialDays: 14, archived: false });
    expect(() => act('M26.A01').input.parse({ productId, label: 'x', amountMinor: 19.99, currency: 'USD' })).toThrow();
    expect(() => act('M26.A01').input.parse({ productId, label: 'x', amountMinor: -1, currency: 'USD' })).toThrow();
    await expect(run('M26.A01', { productId, label: 'x', amountMinor: 100, currency: 'USD', trialDays: 7 })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M26.A01', { productId: 'prd_9999', label: 'x', amountMinor: 1, currency: 'USD' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    store.c('products').update(productId, { archived: true });
    await expect(run('M26.A01', { productId, label: 'x', amountMinor: 1, currency: 'USD' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('list: product, interval, recurring and archived filters (archived hidden by default)', async () => {
    const one = await run('M26.A01', { productId, label: 'One', amountMinor: 1000, currency: 'USD' });
    const mo = await run('M26.A01', { productId, label: 'Mo', amountMinor: 100, currency: 'USD', interval: 'month' });
    const ids = async (f: object): Promise<string[]> => (await run('M26.A03', { productIds: [productId], ...f })).items.map((x: { id: string }) => x.id);
    expect(await ids({})).toEqual([mo.id, one.id]); // sorted by amount
    expect(await ids({ recurring: true })).toEqual([mo.id]);
    expect(await ids({ intervals: ['one_time'] })).toEqual([one.id]);
    await run('M26.A10', { id: one.id });
    expect(await ids({})).toEqual([mo.id]);
    expect(await ids({ includeArchived: true })).toEqual([mo.id, one.id]);
  });

  it('field setters change one thing and keep the rest', async () => {
    const p = await run('M26.A01', { productId, label: 'Mo', amountMinor: 100, currency: 'USD', interval: 'month', trialDays: 7 });
    expect(await run('M26.A04', { id: p.id, label: 'Monthly' })).toMatchObject({ label: 'Monthly', amountMinor: 100 });
    expect(await run('M26.A05', { id: p.id, amountMinor: 250 })).toMatchObject({ amountMinor: 250, currency: 'USD' });
    expect(await run('M26.A06', { id: p.id, currency: 'inr' })).toMatchObject({ currency: 'INR', amountMinor: 250 });
    expect(await run('M26.A07', { id: p.id, interval: 'year' })).toMatchObject({ interval: 'year', trialDays: 7 });
    expect(await run('M26.A07', { id: p.id, interval: 'one_time' })).toMatchObject({ interval: 'one_time', trialDays: null });
  });

  it('trial: recurring only; 0 or null removes it', async () => {
    const one = await run('M26.A01', { productId, label: 'One', amountMinor: 100, currency: 'USD' });
    await expect(run('M26.A08', { id: one.id, trialDays: 7 })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect((await run('M26.A08', { id: one.id, trialDays: null })).trialDays).toBeNull();
    await run('M26.A07', { id: one.id, interval: 'month' });
    expect((await run('M26.A08', { id: one.id, trialDays: 30 })).trialDays).toBe(30);
    expect((await run('M26.A08', { id: one.id, trialDays: 0 })).trialDays).toBeNull();
  });

  it('archived prices are frozen; the default price cannot be archived; default must belong to a live product and price', async () => {
    const a = await run('M26.A01', { productId, label: 'A', amountMinor: 100, currency: 'USD' });
    const b = await run('M26.A01', { productId, label: 'B', amountMinor: 200, currency: 'USD' });
    expect(await run('M26.A09', { id: a.id })).toMatchObject({ id: productId, defaultPriceId: a.id });
    await expect(run('M26.A09', { id: a.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M26.A10', { id: a.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(await run('M26.A10', { id: b.id })).toMatchObject({ archived: true });
    await expect(run('M26.A05', { id: b.id, amountMinor: 1 })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M26.A09', { id: b.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await run('M26.A09', { id: (await run('M26.A01', { productId, label: 'C', amountMinor: 1, currency: 'USD' })).id });
    expect(await run('M26.A10', { id: a.id })).toMatchObject({ archived: true });
  });
});
