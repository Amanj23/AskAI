/**
 * M31 Coupons. Catalog: "Configure and validate promotional discounts."
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import {
  defineModule, getAction, searchAction, createAction, patchAction, customAction, assertRef,
  eq, contains, gte, lte, derived,
} from '../factories/index.ts';
import { iso, checkCoupon } from './_shared-d.ts';

const discountType = z.enum(['percent', 'fixed']);

function assertUsable(c: { id: string; active: boolean }): void {
  if (!c.active) throw new ActionError('GUARD_FAILED', `Coupon ${c.id} is deactivated and cannot be changed`);
}
function assertWindow(from: string | null, until: string | null): void {
  if (from && until && Date.parse(until) <= Date.parse(from)) throw new ActionError('VALIDATION', 'validUntil must be after validFrom');
}

export default defineModule({
  id: 'M31',
  key: 'coupons',
  name: 'Coupons',
  description: 'Configure and validate promotional discounts.',
  entity: 'coupons',
  actions: [
    createAction({
      id: 'M31.A01', name: 'Create coupon',
      description: 'Create a promotional coupon code: percent or fixed amount (minor units + currency), optional validity window, redemption limit and product restriction. Codes are unique (case-insensitive).',
      synonyms: ['new promo code', 'add discount code', 'make a voucher', 'set up a promotion'],
      overlapGroup: 'create', useWhen: 'Creating a discount code. Not for prices, quotes or invoices.',
      needs: ['M25.A03'],
      entity: 'coupons',
      input: z.object({
        code: z.string().min(2).max(40).regex(/^[A-Za-z0-9_-]+$/),
        description: z.string().max(500).optional(),
        discountType,
        discountValue: z.number().positive().describe('percent (0-100] or fixed amount in minor units'),
        currency: z.string().length(3).optional().describe('required for fixed coupons'),
        validFrom: iso.optional(), validUntil: iso.optional(),
        redemptionLimit: z.number().int().positive().optional(),
        productIds: z.array(z.string()).max(100).optional().describe('restrict to these products; empty = all'),
      }),
      refs: { productIds: 'products' },
      validate: (i, ctx) => {
        const code = i.code.toUpperCase();
        if (ctx.store.c('coupons').count((c) => c.code.toUpperCase() === code) > 0) throw new ActionError('CONFLICT', `Coupon code ${code} already exists`);
        if (i.discountType === 'percent' && i.discountValue > 100) throw new ActionError('VALIDATION', 'Percent discount cannot exceed 100');
        if (i.discountType === 'fixed' && (!i.currency || !Number.isInteger(i.discountValue))) throw new ActionError('VALIDATION', 'Fixed coupons need a currency and an integer amount in minor units');
        assertWindow(i.validFrom ?? null, i.validUntil ?? null);
      },
      build: (i) => ({
        code: i.code.toUpperCase(), description: i.description ?? '', discountType: i.discountType, discountValue: i.discountValue,
        currency: i.discountType === 'fixed' ? (i.currency ?? null) : null, validFrom: i.validFrom ?? null, validUntil: i.validUntil ?? null,
        redemptionLimit: i.redemptionLimit ?? null, redemptions: 0, productIds: i.productIds ?? [], active: true,
      }),
    }),

    getAction({
      id: 'M31.A02', name: 'Get coupon details',
      description: 'Fetch one coupon by id with its discount, window, limit, redemptions and product restrictions.',
      synonyms: ['show coupon', 'coupon info', 'look at promo code'],
      overlapGroup: 'get', useWhen: 'The record is a coupon.', needs: ['M31.A03'], entity: 'coupons',
    }),

    searchAction({
      id: 'M31.A03', name: 'Search coupons',
      description: 'Find coupons by code or description text, active flag, discount type, product, or whether they are currently valid (active, inside window, under redemption limit).',
      synonyms: ['list coupons', 'find promo code', 'which discounts are live', 'expired coupons'],
      overlapGroup: 'search', useWhen: 'Looking for discount codes.', entity: 'coupons',
      textFields: ['code', 'description'],
      filters: {
        active: eq('active', z.boolean()),
        discountType: eq('discountType', discountType),
        code: contains('code', z.string()),
        productId: derived(z.string(), (r, id) => { const p = r.productIds as string[]; return p.includes(id); }),
        validNow: derived(z.boolean().describe('active, inside validity window and under redemption limit'), (r, v, ctx) => {
          const now = ctx.clock.now().getTime();
          const ok = r.active === true
            && (r.validFrom === null || Date.parse(r.validFrom as string) <= now)
            && (r.validUntil === null || Date.parse(r.validUntil as string) >= now)
            && (r.redemptionLimit === null || (r.redemptions as number) < (r.redemptionLimit as number));
          return ok === v;
        }),
        expiresBefore: lte('validUntil', iso), expiresAfter: gte('validUntil', iso),
      },
      defaultSort: (a, b) => a.code.localeCompare(b.code),
    }),

    patchAction({
      id: 'M31.A04', name: 'Update coupon description',
      description: "Replace a coupon's description text.",
      synonyms: ['edit coupon notes', 'rename promotion text', 'change coupon blurb'],
      entity: 'coupons',
      input: z.object({ id: z.string(), description: z.string().max(500) }),
      apply: (_c, i) => ({ description: i.description }),
    }),

    patchAction({
      id: 'M31.A05', name: 'Set discount value',
      description: 'Change the discount amount of an active coupon: percent (0-100] or fixed minor units. Does not change already-submitted orders.',
      synonyms: ['change discount to', 'make it 20% off', 'adjust coupon amount'],
      entity: 'coupons',
      input: z.object({ id: z.string(), discountValue: z.number().positive() }),
      guard: (c, i) => {
        assertUsable(c);
        if (c.discountType === 'percent' && i.discountValue > 100) throw new ActionError('VALIDATION', 'Percent discount cannot exceed 100');
        if (c.discountType === 'fixed' && !Number.isInteger(i.discountValue)) throw new ActionError('VALIDATION', 'Fixed discount must be an integer in minor units');
      },
      apply: (_c, i) => ({ discountValue: i.discountValue }),
    }),

    patchAction({
      id: 'M31.A06', name: 'Set coupon validity window',
      description: 'Set when an active coupon starts and ends (either may be null for open-ended). End must be after start.',
      synonyms: ['coupon start and end date', 'extend promotion', 'make coupon expire on'],
      entity: 'coupons',
      input: z.object({ id: z.string(), validFrom: iso.nullable().optional(), validUntil: iso.nullable().optional() }),
      guard: (c, i) => {
        assertUsable(c);
        if (i.validFrom === undefined && i.validUntil === undefined) throw new ActionError('VALIDATION', 'Provide validFrom and/or validUntil');
        assertWindow(i.validFrom === undefined ? c.validFrom : i.validFrom, i.validUntil === undefined ? c.validUntil : i.validUntil);
      },
      apply: (_c, i) => ({ ...(i.validFrom !== undefined ? { validFrom: i.validFrom } : {}), ...(i.validUntil !== undefined ? { validUntil: i.validUntil } : {}) }),
    }),

    patchAction({
      id: 'M31.A07', name: 'Set redemption limit',
      description: 'Cap how many times an active coupon can be redeemed (null removes the cap). Cannot be set below redemptions already used.',
      synonyms: ['limit coupon uses', 'max redemptions', 'cap promo usage'],
      entity: 'coupons',
      input: z.object({ id: z.string(), redemptionLimit: z.number().int().positive().nullable() }),
      guard: (c, i) => {
        assertUsable(c);
        if (i.redemptionLimit !== null && i.redemptionLimit < c.redemptions) {
          throw new ActionError('GUARD_FAILED', `Limit ${i.redemptionLimit} is below the ${c.redemptions} redemptions already used`);
        }
      },
      apply: (_c, i) => ({ redemptionLimit: i.redemptionLimit }),
    }),

    patchAction({
      id: 'M31.A08', name: 'Restrict coupon to products',
      description: 'Restrict an active coupon to specific products (replaces the list; empty list lifts the restriction). The discount applies to eligible lines only.',
      synonyms: ['limit coupon to product', 'only valid for', 'product-specific discount'],
      needs: ['M25.A03'],
      kind: 'link', entity: 'coupons',
      input: z.object({ id: z.string(), productIds: z.array(z.string()).max(100) }),
      refs: { productIds: 'products' },
      guard: (c) => assertUsable(c),
      apply: (_c, i) => ({ productIds: [...new Set(i.productIds)] }),
    }),

    customAction({
      id: 'M31.A09', name: 'Validate coupon for order', kind: 'custom', risk: 'read',
      description: 'Check whether a coupon can be applied to an order now. Returns {valid, reason, discountMinor}: invalid if deactivated, outside its window, redemption limit reached, wrong currency, or no line matches its product restriction. Does not change anything.',
      synonyms: ['can this code be used', 'check promo code on order', 'will coupon work', 'preview discount'],
      needs: ['M31.A03', 'M32.A03'],
      entity: 'coupons',
      input: z.object({ couponId: z.string(), orderId: z.string() }),
      output: z.object({ couponId: z.string(), orderId: z.string(), valid: z.boolean(), reason: z.string().nullable(), discountMinor: z.number() }),
      handler: (i, ctx) => {
        const coupon = assertRef(ctx.store, 'coupons', i.couponId);
        const order = assertRef(ctx.store, 'orders', i.orderId);
        const r = checkCoupon(ctx, coupon, order);
        return { couponId: coupon.id, orderId: order.id, ...r };
      },
    }),

    patchAction({
      id: 'M31.A10', name: 'Deactivate coupon',
      description: 'Permanently switch a coupon off so it can no longer be applied. There is no reactivate action. Orders that already used it are unaffected.',
      synonyms: ['disable promo code', 'turn off coupon', 'end promotion now', 'retire coupon'],
      kind: 'transition', risk: 'destructive', entity: 'coupons',
      input: z.object({ id: z.string() }),
      guard: (c) => { if (!c.active) throw new ActionError('CONFLICT', `Coupon ${c.id} is already deactivated`); },
      apply: () => ({ active: false }),
    }),
  ],
});
