import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';
 import mod from './m31-coupons.ts';

let store: Store;
let ctx: HandlerContext<Store>;
beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any
const names = (m: { actions: { name: string }[] }): string[] => m.actions.map((a) => a.name);

const T = (): number => store.clock.now().getTime();
const iso = (ms: number): string => new Date(ms).toISOString();
const mkOrder = (over: Record<string, unknown> = {}): { id: string } => store.c('orders').insert({
  number: 'ORD-T', contactId: store.c('contacts').all()[0]!.id, status: 'draft', lineItems: [{ id: 'li_1', productId: null, description: 'x', quantity: 2, unitAmountMinor: 5000 }],
  shippingAddress: null, couponId: null, subtotal: 10000, discountMinor: 0, taxMinor: 0, total: 10000, currency: 'USD', submittedAt: null, fulfilledAt: null, ...over,
} as never);
const mkCoupon = (over: Record<string, unknown> = {}): { id: string } => store.c('coupons').insert({
  code: `T-${store.c('coupons').count()}`, description: '', discountType: 'percent', discountValue: 10, currency: null, validFrom: null, validUntil: null,
  redemptionLimit: null, redemptions: 0, productIds: [], active: true, ...over,
} as never);

describe('M31 Coupons', () => {
  it('has the 10 catalog actions with exact names and D-12 risk tags', () => {
    expect(names(mod)).toEqual(['Create coupon', 'Get coupon details', 'Search coupons', 'Update coupon description', 'Set discount value',
      'Set coupon validity window', 'Set redemption limit', 'Restrict coupon to products', 'Validate coupon for order', 'Deactivate coupon']);
    expect(act('M31.A09').risk).toBe('read');
    expect(act('M31.A10').risk).toBe('destructive');
  });

  it('create enforces unique code, percent <= 100, fixed needs currency, window order', async () => {
    const c = await run('M31.A01', { code: 'summer20', discountType: 'percent', discountValue: 20 });
    expect(c).toMatchObject({ code: 'SUMMER20', active: true, redemptions: 0, currency: null });
    await expect(run('M31.A01', { code: 'SUMMER20', discountType: 'percent', discountValue: 5 })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M31.A01', { code: 'BIG', discountType: 'percent', discountValue: 120 })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M31.A01', { code: 'FIX', discountType: 'fixed', discountValue: 500 })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M31.A01', { code: 'WIN', discountType: 'percent', discountValue: 5, validFrom: '2026-12-20T00:00:00Z', validUntil: '2026-12-19T00:00:00Z' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M31.A01', { code: 'PRD', discountType: 'percent', discountValue: 5, productIds: ['prd_9999'] })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('validate returns reasons for each failure mode and the discount when valid', async () => {
    const o = mkOrder();
    const v = async (cp: { id: string }): Promise<any> => run('M31.A09', { couponId: cp.id, orderId: o.id }); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(await v(mkCoupon({ discountValue: 25 }))).toMatchObject({ valid: true, reason: null, discountMinor: 2500 });
    expect(await v(mkCoupon({ discountType: 'fixed', discountValue: 99999, currency: 'USD' }))).toMatchObject({ valid: true, discountMinor: 10000 });
    expect(await v(mkCoupon({ active: false }))).toMatchObject({ valid: false, discountMinor: 0 });
    expect((await v(mkCoupon({ validFrom: iso(T() + 86400000) }))).reason).toMatch(/not valid until/);
    expect((await v(mkCoupon({ validUntil: iso(T() - 1000) }))).reason).toMatch(/expired/);
    expect((await v(mkCoupon({ redemptionLimit: 3, redemptions: 3 }))).reason).toMatch(/limit reached/);
    expect((await v(mkCoupon({ discountType: 'fixed', discountValue: 100, currency: 'EUR' }))).reason).toMatch(/EUR/);
    expect((await v(mkCoupon({ productIds: ['prd_0001'] }))).reason).toMatch(/product/);
    await expect(run('M31.A09', { couponId: 'cpn_9999', orderId: o.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('validate applies product restriction to eligible lines only', async () => {
    const o = mkOrder({ lineItems: [
      { id: 'li_1', productId: 'prd_0001', description: 'a', quantity: 1, unitAmountMinor: 4000 },
      { id: 'li_2', productId: 'prd_0002', description: 'b', quantity: 1, unitAmountMinor: 6000 },
    ] });
    const cp = mkCoupon({ discountValue: 50, productIds: ['prd_0002'] });
    expect(await run('M31.A09', { couponId: cp.id, orderId: o.id })).toMatchObject({ valid: true, discountMinor: 3000 });
  });

  it('validate does not write', async () => {
    const o = mkOrder(); const cp = mkCoupon();
    const h = store.hash();
    await run('M31.A09', { couponId: cp.id, orderId: o.id });
    expect(store.hash()).toBe(h);
  });

  it('setters are blocked on deactivated coupons and respect limits', async () => {
    const cp = mkCoupon({ redemptions: 4, redemptionLimit: 10 });
    await expect(run('M31.A07', { id: cp.id, redemptionLimit: 3 })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(await run('M31.A07', { id: cp.id, redemptionLimit: 4 })).toMatchObject({ redemptionLimit: 4 });
    expect(await run('M31.A07', { id: cp.id, redemptionLimit: null })).toMatchObject({ redemptionLimit: null });
    await expect(run('M31.A05', { id: cp.id, discountValue: 150 })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M31.A06', { id: cp.id })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M31.A06', { id: cp.id, validFrom: '2026-12-20T00:00:00Z', validUntil: '2026-12-01T00:00:00Z' })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(await run('M31.A08', { id: cp.id, productIds: ['prd_0001', 'prd_0001'] })).toMatchObject({ productIds: ['prd_0001'] });
    await run('M31.A10', { id: cp.id });
    await expect(run('M31.A05', { id: cp.id, discountValue: 5 })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M31.A10', { id: cp.id })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('search validNow matches the validity definition', async () => {
    const res = await run('M31.A03', { validNow: true, limit: 200 });
    const now = T();
    const expected = store.c('coupons').count((c) => c.active && (!c.validFrom || Date.parse(c.validFrom) <= now) && (!c.validUntil || Date.parse(c.validUntil) >= now) && (c.redemptionLimit === null || c.redemptions < c.redemptionLimit));
    expect(res.total).toBe(expected);
    const codes = (await run('M31.A03', { validNow: true, limit: 200 })).items.map((c: { code: string }) => c.code);
    expect(codes).toContain('WELCOME10');
    expect(codes).not.toContain('SPRING15'); // expired
    expect(codes).not.toContain('NEWYEAR20'); // not started
    expect(codes).not.toContain('LEGACY5'); // inactive
  });
});
