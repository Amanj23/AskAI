import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';
import mod from '././m32-orders.ts';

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
const mkProduct = (over: Record<string, unknown> = {}): { id: string } => {
  const p = store.c('products').insert({ name: 'T', description: '', sku: null, inventory: 10, trackInventory: false, variants: [], taxCategory: null, defaultPriceId: null, archived: false, ...over } as never);
  const pr = store.c('prices').insert({ productId: p.id, label: 'std', amountMinor: 1000, currency: 'USD', interval: 'one_time', trialDays: null, archived: false });
  return store.c('products').update(p.id, { defaultPriceId: pr.id }).after!;
};
const addr = { line1: '1 Main', city: 'Austin', state: 'Texas', postalCode: '73301', country: 'US' };

const contact = (): string => store.c('contacts').all()[0]!.id;

describe('M32 Orders', () => {
  it('has the 10 catalog actions with exact names and risk tags', () => {
    expect(nameList()).toEqual(['Create draft order', 'Get order details', 'Search orders', 'Add order line item', 'Update order quantity',
      'Set order shipping address', 'Apply coupon to order', 'Submit order', 'Cancel order', 'Mark order fulfilled']);
    expect(act('M32.A09').risk).toBe('destructive');
    expect(act('M32.A03').risk).toBe('read');
  });

  it('totals come from line items and recompute on add/update/remove', async () => {
    const p = mkProduct();
    const o = await run('M32.A01', { contactId: contact(), lineItems: [{ productId: p.id, quantity: 2 }] });
    expect(o).toMatchObject({ status: 'draft', subtotal: 2000, discountMinor: 0, total: 2000 });
    const o2 = await run('M32.A04', { id: o.id, description: 'Setup fee', quantity: 1, unitAmountMinor: 500 });
    expect(o2).toMatchObject({ subtotal: 2500, total: 2500 });
    const o3 = await run('M32.A05', { id: o.id, lineItemId: o.lineItems[0].id, quantity: 3 });
    expect(o3.subtotal).toBe(3500);
    const o4 = await run('M32.A05', { id: o.id, lineItemId: o.lineItems[0].id, quantity: 0 });
    expect(o4.lineItems).toHaveLength(1);
    await expect(run('M32.A05', { id: o.id, lineItemId: 'nope', quantity: 1 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(run('M32.A04', { id: o.id, quantity: 1 })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M32.A01', { contactId: contact(), lineItems: [{ productId: 'prd_9999', quantity: 1 }] })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('tax rules feed the order total (exclusive adds, inclusive is carved out)', async () => {
    store.c('taxRules').insert({ name: 'TX', ratePercent: 10, region: 'US-TX', productTaxCategory: null, inclusive: false, active: true });
    const p = mkProduct();
    const o = await run('M32.A01', { contactId: contact(), lineItems: [{ productId: p.id, quantity: 1 }], shippingAddress: addr });
    expect(o).toMatchObject({ subtotal: 1000, taxMinor: 100, total: 1100 });
  });

  it('apply coupon uses coupon validation; discount follows line edits; submit counts the redemption', async () => {
    const p = mkProduct();
    const o = await run('M32.A01', { contactId: contact(), lineItems: [{ productId: p.id, quantity: 2 }] });
    const bad = store.c('coupons').find((c) => !c.active)[0]!;
    await expect(run('M32.A07', { id: o.id, couponId: bad.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const cp = store.c('coupons').insert({ code: 'T10', description: '', discountType: 'percent', discountValue: 10, currency: null, validFrom: null, validUntil: null, redemptionLimit: 1, redemptions: 0, productIds: [], active: true });
    const applied = await run('M32.A07', { id: o.id, couponId: cp.id });
    expect(applied).toMatchObject({ couponId: cp.id, discountMinor: 200, total: 1800 });
    expect((await run('M32.A04', { id: o.id, description: 'x', quantity: 1, unitAmountMinor: 1000 })).discountMinor).toBe(300);
    const sub = await run('M32.A08', { id: o.id });
    expect(sub).toMatchObject({ status: 'submitted', submittedAt: store.clock.now().toISOString() });
    expect(store.c('coupons').require(cp.id).redemptions).toBe(1);
    // limit now reached: a second order cannot use it
    const o2 = await run('M32.A01', { contactId: contact(), lineItems: [{ productId: p.id, quantity: 1 }] });
    await expect(run('M32.A07', { id: o2.id, couponId: cp.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    // cancelling the submitted order releases the redemption
    await run('M32.A09', { id: o.id });
    expect(store.c('coupons').require(cp.id).redemptions).toBe(0);
  });

  it('submit needs a line, and a shipping address when any line is physical', async () => {
    const empty = await run('M32.A01', { contactId: contact() });
    await expect(run('M32.A08', { id: empty.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const phys = mkProduct({ trackInventory: true });
    const digital = mkProduct({ trackInventory: false });
    const o = await run('M32.A01', { contactId: contact(), lineItems: [{ productId: phys.id, quantity: 1 }] });
    await expect(run('M32.A08', { id: o.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(store.c('orders').require(o.id).status).toBe('draft');
    await run('M32.A06', { id: o.id, shippingAddress: addr });
    expect((await run('M32.A08', { id: o.id })).status).toBe('submitted');
    const d = await run('M32.A01', { contactId: contact(), lineItems: [{ productId: digital.id, quantity: 1 }] });
    expect((await run('M32.A08', { id: d.id })).status).toBe('submitted');
  });

  it('cancel only before fulfilment; fulfil only submitted; drafts only for edits', async () => {
    const p = mkProduct();
    const o = await run('M32.A01', { contactId: contact(), lineItems: [{ productId: p.id, quantity: 1 }] });
    await expect(run('M32.A10', { id: o.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    await run('M32.A08', { id: o.id });
    await expect(run('M32.A04', { id: o.id, productId: p.id, quantity: 1 })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(await run('M32.A10', { id: o.id })).toMatchObject({ status: 'fulfilled', fulfilledAt: store.clock.now().toISOString() });
    await expect(run('M32.A09', { id: o.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    await expect(run('M32.A06', { id: o.id, shippingAddress: addr })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const d = await run('M32.A01', { contactId: contact() });
    expect((await run('M32.A09', { id: d.id })).status).toBe('cancelled');
  });

  it('search filters by productId and statuses', async () => {
    const p = mkProduct();
    const o = await run('M32.A01', { contactId: contact(), lineItems: [{ productId: p.id, quantity: 1 }] });
    expect((await run('M32.A03', { productId: p.id })).items.map((x: { id: string }) => x.id)).toEqual([o.id]);
    expect((await run('M32.A03', { statuses: ['draft'], limit: 200 })).total).toBe(store.c('orders').count((x) => x.status === 'draft'));
  });
});
