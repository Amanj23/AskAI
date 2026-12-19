import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';

import mod from './m25-products.ts';

let store: Store;
let ctx: HandlerContext<Store>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any

beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});

describe('M25 Products', () => {
  it('has the 10 catalog actions with exact names and risk tags', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Create product', 'Get product details', 'Search products', 'Update product details', 'Archive product', 'Add product variant',
      'Update product variant', 'Set product SKU', 'Set inventory quantity', 'Get inventory availability',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M25.A02': 'read', 'M25.A03': 'read', 'M25.A10': 'read', 'M25.A05': 'destructive', 'M25.A01': 'write', 'M25.A09': 'write' });
  });

  it('create: SKU unique across products and variants (case-insensitive); inventory needs tracking', async () => {
    const p = await run('M25.A01', { name: 'Mug', sku: 'MUG-1', trackInventory: true, inventory: 10 });
    expect(p).toMatchObject({ sku: 'MUG-1', inventory: 10, trackInventory: true, variants: [], archived: false, defaultPriceId: null });
    await expect(run('M25.A01', { name: 'Mug 2', sku: 'mug-1' })).rejects.toMatchObject({ code: 'CONFLICT' });
    const existing = store.c('products').all().find((x) => x.sku)!;
    await expect(run('M25.A01', { name: 'Dup', sku: existing.sku })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M25.A01', { name: 'No track', inventory: 5 })).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('search: inStock, low stock and sku filters', async () => {
    await run('M25.A01', { name: 'Out of stock thing', sku: 'OOS-1', trackInventory: true, inventory: 0 });
    await run('M25.A01', { name: 'Untracked thing', sku: 'UNT-1' });
    const inStock = await run('M25.A03', { inStock: true, limit: 200 });
    expect(inStock.items.some((p: { sku: string }) => p.sku === 'UNT-1')).toBe(true);
    expect(inStock.items.some((p: { sku: string }) => p.sku === 'OOS-1')).toBe(false);
    const out = await run('M25.A03', { inStock: false, limit: 200 });
    expect(out.items.map((p: { sku: string }) => p.sku)).toContain('OOS-1');
    const low = await run('M25.A03', { maxInventory: 0, limit: 200 });
    expect(low.items.every((p: { trackInventory: boolean; inventory: number }) => p.trackInventory && p.inventory === 0)).toBe(true);
    expect((await run('M25.A03', { sku: 'oos' })).total).toBe(1);
    expect((await run('M25.A03', { sku: 'OOS' })).total).toBe(1);
  });

  it('update details requires a field; archive hides the product and blocks further edits', async () => {
    const p = await run('M25.A01', { name: 'Thing', sku: 'THG-1' });
    await expect(run('M25.A04', { id: p.id })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(await run('M25.A04', { id: p.id, name: 'Thing 2', taxCategory: 'goods' })).toMatchObject({ name: 'Thing 2', taxCategory: 'goods' });
    expect(await run('M25.A05', { id: p.id })).toMatchObject({ archived: true });
    await expect(run('M25.A05', { id: p.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M25.A04', { id: p.id, name: 'Nope' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('variants: add keeps unique SKUs and names and sums inventory; update re-sums; SKU can target a variant', async () => {
    const p = await run('M25.A01', { name: 'Shirt', sku: 'SHIRT', trackInventory: true });
    const withS = await run('M25.A06', { id: p.id, name: 'Small', sku: 'SHIRT-S', inventory: 4 });
    expect(withS.variants).toEqual([{ id: 'var_1', name: 'Small', sku: 'SHIRT-S', inventory: 4 }]);
    const withM = await run('M25.A06', { id: p.id, name: 'Medium', sku: 'SHIRT-M', inventory: 6 });
    expect(withM.inventory).toBe(10);
    await expect(run('M25.A06', { id: p.id, name: 'small', sku: 'SHIRT-X' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M25.A06', { id: p.id, name: 'Large', sku: 'shirt-s' })).rejects.toMatchObject({ code: 'CONFLICT' });
    const upd = await run('M25.A07', { id: p.id, variantId: 'var_1', inventory: 1, name: 'XS' });
    expect(upd.variants[0]).toMatchObject({ name: 'XS', inventory: 1 });
    expect(upd.inventory).toBe(7);
    await expect(run('M25.A07', { id: p.id, variantId: 'var_9', name: 'x' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(run('M25.A07', { id: p.id, variantId: 'var_1' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M25.A07', { id: p.id, variantId: 'var_1', sku: 'SHIRT-M' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await run('M25.A07', { id: p.id, variantId: 'var_1', sku: 'SHIRT-S' })).variants[0].sku).toBe('SHIRT-S'); // own SKU is not a conflict
    expect((await run('M25.A08', { id: p.id, variantId: 'var_2', sku: 'SHIRT-MED' })).variants[1].sku).toBe('SHIRT-MED');
    expect((await run('M25.A08', { id: p.id, sku: 'SHIRT-BASE' })).sku).toBe('SHIRT-BASE');
    await expect(run('M25.A08', { id: p.id, sku: 'SHIRT-S' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await run('M25.A08', { id: p.id, sku: 'SHIRT-BASE' })).sku).toBe('SHIRT-BASE'); // re-setting own SKU is fine
  });

  it('set inventory: tracked only; products with variants must be set per variant and the total follows', async () => {
    const plain = await run('M25.A01', { name: 'Untracked', sku: 'U-1' });
    await expect(run('M25.A09', { id: plain.id, quantity: 5 })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const p = await run('M25.A01', { name: 'Tracked', sku: 'T-1', trackInventory: true });
    expect((await run('M25.A09', { id: p.id, quantity: 12 })).inventory).toBe(12);
    await run('M25.A06', { id: p.id, name: 'A', sku: 'T-1A', inventory: 3 });
    await run('M25.A06', { id: p.id, name: 'B', sku: 'T-1B', inventory: 4 });
    await expect(run('M25.A09', { id: p.id, quantity: 9 })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const r = await run('M25.A09', { id: p.id, variantId: 'var_2', quantity: 10 });
    expect(r.inventory).toBe(13);
    await expect(run('M25.A09', { id: p.id, variantId: 'var_7', quantity: 1 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(() => act('M25.A09').input.parse({ id: p.id, quantity: -1 })).toThrow();
  });

  it('availability: tracked, untracked and variant answers; requested quantity check', async () => {
    const p = await run('M25.A01', { name: 'Tracked', sku: 'AV-1', trackInventory: true, inventory: 5 });
    expect(await run('M25.A10', { id: p.id, quantity: 5 })).toMatchObject({ available: 5, inStock: true, canFulfil: true, requested: 5 });
    expect(await run('M25.A10', { id: p.id, quantity: 6 })).toMatchObject({ canFulfil: false });
    const u = await run('M25.A01', { name: 'Untracked', sku: 'AV-2' });
    expect(await run('M25.A10', { id: u.id, quantity: 1000 })).toMatchObject({ available: null, inStock: true, canFulfil: true });
    await run('M25.A06', { id: p.id, name: 'V', sku: 'AV-1V', inventory: 0 });
    const v = await run('M25.A10', { id: p.id, variantId: 'var_1', quantity: 1 });
    expect(v).toMatchObject({ available: 0, inStock: false, canFulfil: false });
    expect(v.variants).toHaveLength(1);
    await expect(run('M25.A10', { id: p.id, variantId: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
