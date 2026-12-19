import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';
import mod from '././m34-tax-rules.ts';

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

const contact = (): string => store.c('contacts').all()[0]!.id;
const mkOrder = (lines: { productId: string | null; q: number; unit: number }[], over: Record<string, unknown> = {}): { id: string } => {
  const lineItems = lines.map((l, i) => ({ id: `li_${i + 1}`, productId: l.productId, description: `L${i}`, quantity: l.q, unitAmountMinor: l.unit }));
  const subtotal = lineItems.reduce((s, l) => s + l.quantity * l.unitAmountMinor, 0);
  return store.c('orders').insert({
    number: 'ORD-T', contactId: contact(), status: 'draft', lineItems, shippingAddress: { line1: 'a', city: 'b', state: 'CA', postalCode: '1', country: 'US' }, couponId: null,
    subtotal, discountMinor: 0, taxMinor: 0, total: subtotal, currency: 'USD', submittedAt: null, fulfilledAt: null, ...over,
  } as never);
};
const rule = (over: Record<string, unknown>): { id: string } => store.c('taxRules').insert({ name: 'R', ratePercent: 10, region: 'US-CA', productTaxCategory: null, inclusive: false, active: true, ...over } as never);

describe('M34 Tax Rules', () => {
  it('has the 10 catalog actions with exact names and risk tags', () => {
    expect(nameList()).toEqual(['Create tax rule', 'Get tax rule', 'List tax rules', 'Set tax rate', 'Set applicable region', 'Set product tax category',
      'Set tax-inclusive pricing', 'Record customer tax exemption', 'Calculate tax for order', 'Deactivate tax rule']);
    expect(act('M34.A09').risk).toBe('read');
    expect(act('M34.A10').risk).toBe('destructive');
  });

  it('create normalises region, rejects duplicate active region+category; deactivate frees it', async () => {
    const r = await run('M34.A01', { name: 'Ontario', ratePercent: 13, region: 'ca-on' });
    expect(r.region).toBe('CA-ON');
    await expect(run('M34.A01', { name: 'dup', ratePercent: 1, region: 'CA-ON' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M34.A01', { name: 'bad', ratePercent: 101, region: 'CA' })).rejects.toThrow();
    await run('M34.A10', { id: r.id });
    await expect(run('M34.A04', { id: r.id, ratePercent: 5 })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M34.A10', { id: r.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await run('M34.A01', { name: 'again', ratePercent: 1, region: 'CA-ON' })).active).toBe(true);
  });

  it('exemptions: validUntil must be future, certificate unique, contact must exist', async () => {
    const c = contact();
    await expect(run('M34.A08', { contactId: c, reason: 'r', certificateNumber: 'X1', validUntil: '2000-01-01T00:00:00Z' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M34.A08', { contactId: 'con_9999', reason: 'r', certificateNumber: 'X1' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await run('M34.A08', { contactId: c, reason: 'r', certificateNumber: 'X1' })).toMatchObject({ validUntil: null });
    await expect(run('M34.A08', { contactId: c, reason: 'r', certificateNumber: 'X1' })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('calculate: exclusive vs inclusive, category-specific beats generic, per-line breakdown', async () => {
    for (const r of store.c('taxRules').all()) store.c('taxRules').update(r.id, { active: false });
    const ess = mkProduct({ taxCategory: 'essentials' });
    const gen = mkProduct({ taxCategory: null });
    rule({ ratePercent: 10, region: 'US-CA' });
    rule({ ratePercent: 5, region: 'US-CA', productTaxCategory: 'essentials' });
    const o = mkOrder([{ productId: ess.id, q: 2, unit: 1000 }, { productId: gen.id, q: 1, unit: 1000 }]);
    const r = await run('M34.A09', { orderId: o.id });
    expect(r.region).toBe('US-CA');
    expect(r.lines.map((l: { ratePercent: number; taxMinor: number }) => [l.ratePercent, l.taxMinor])).toEqual([[5, 100], [10, 100]]);
    expect(r).toMatchObject({ totalTaxMinor: 200, exclusiveTaxMinor: 200, inclusiveTaxMinor: 0, exempt: false });
    // inclusive: tax is carved out of the price, nothing added on top
    for (const x of store.c('taxRules').all()) store.c('taxRules').update(x.id, { inclusive: true });
    const inc = await run('M34.A09', { orderId: o.id });
    expect(inc.lines[1]).toMatchObject({ inclusive: true, taxMinor: 91, totalWithTaxMinor: 1000 });
    expect(inc).toMatchObject({ exclusiveTaxMinor: 0 });
  });

  it('calculate: region derived from address (state names), country fallback, override, inactive rules ignored, discount spread', async () => {
    for (const r of store.c('taxRules').all()) store.c('taxRules').update(r.id, { active: false });
    rule({ ratePercent: 8, region: 'US' });
    rule({ ratePercent: 20, region: 'US-TX' });
    const p = mkProduct();
    const o = mkOrder([{ productId: p.id, q: 1, unit: 10000 }], { shippingAddress: { line1: 'a', city: 'b', state: 'Texas', postalCode: '1', country: 'US' }, discountMinor: 1000 });
    expect((await run('M34.A09', { orderId: o.id })).lines[0]).toMatchObject({ ratePercent: 20, taxableMinor: 9000, taxMinor: 1800 });
    expect((await run('M34.A09', { orderId: o.id, region: 'US-NY' })).lines[0]).toMatchObject({ ratePercent: 8, taxMinor: 720 });
    const none = mkOrder([{ productId: p.id, q: 1, unit: 100 }], { shippingAddress: null });
    expect(await run('M34.A09', { orderId: none.id })).toMatchObject({ region: null, totalTaxMinor: 0 });
    await expect(run('M34.A09', { orderId: 'ord_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('calculate: unexpired exemption zeroes tax, expired exemption does not', async () => {
    for (const r of store.c('taxRules').all()) store.c('taxRules').update(r.id, { active: false });
    rule({ ratePercent: 10 });
    const p = mkProduct();
    const o = mkOrder([{ productId: p.id, q: 1, unit: 1000 }]);
    store.c('taxExemptions').insert({ contactId: contact(), reason: 'old', certificateNumber: 'OLD', validUntil: '2020-01-01T00:00:00Z' });
    expect((await run('M34.A09', { orderId: o.id })).totalTaxMinor).toBe(100);
    await run('M34.A08', { contactId: contact(), reason: 'NGO', certificateNumber: 'NEW1' });
    expect(await run('M34.A09', { orderId: o.id })).toMatchObject({ exempt: true, totalTaxMinor: 0 });
  });

  it('setters validate and keep rules unique', async () => {
    for (const r of store.c('taxRules').all()) store.c('taxRules').update(r.id, { active: false });
    const a = rule({ region: 'US-CA' });
    const b = rule({ region: 'US-NY' });
    await expect(run('M34.A05', { id: b.id, region: 'US-CA' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await run('M34.A06', { id: b.id, productTaxCategory: 'food' })).productTaxCategory).toBe('food');
    expect((await run('M34.A07', { id: a.id, inclusive: true })).inclusive).toBe(true);
    expect((await run('M34.A03', { active: true, limit: 200 })).total).toBe(2);
  });
});
