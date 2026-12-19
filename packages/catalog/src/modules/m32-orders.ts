/**
 * M32 Orders. Catalog: "Track purchases and fulfillment status."
 * Totals: subtotal = sum(qty x unit); discount from the applied coupon; taxMinor = tax added on top of prices (exclusive rules only);
 * total = subtotal - discount + taxMinor. Draft edits recompute all three.
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import type { HandlerContext } from '@askai/core';
import type { EntityTypes, Store } from '@askai/store';
import {
  defineModule, getAction, searchAction, createAction, patchAction, transitionAction, assertRef,
  eq, inList, gte, lte, derived,
} from '../factories/index.ts';
import { iso, checkCoupon, calculateTax, subtotalOf, nextSubId } from './_shared-d.ts';

type Order = EntityTypes['orders'];
type Line = Order['lineItems'][number];
type Ctx = HandlerContext<Store>;

const status = z.enum(['draft', 'submitted', 'fulfilled', 'cancelled']);
const addressIn = z.object({ line1: z.string().min(1), city: z.string().min(1), state: z.string().min(1), postalCode: z.string().min(1), country: z.string().min(2).max(60) });
const lineIn = z.object({
  productId: z.string().optional().describe('products id; omit for a custom line'),
  quantity: z.number().int().positive().max(10000),
  unitAmountMinor: z.number().int().nonnegative().optional().describe('defaults to the product default price'),
  description: z.string().max(300).optional(),
});

/** A line is physical when its product tracks inventory (D-09). */
function isPhysical(ctx: Ctx, l: Line): boolean {
  return l.productId !== null && ctx.store.c('products').get(l.productId)?.trackInventory === true;
}

function buildLine(ctx: Ctx, spec: z.infer<typeof lineIn>, currency: string, existing: string[]): Line {
  let unit = spec.unitAmountMinor;
  let description = spec.description;
  if (spec.productId) {
    const p = assertRef(ctx.store, 'products', spec.productId);
    if (p.archived) throw new ActionError('GUARD_FAILED', `Product ${p.id} is archived`);
    description ??= p.name;
    if (unit === undefined) {
      const price = p.defaultPriceId ? ctx.store.c('prices').get(p.defaultPriceId) : undefined;
      if (!price) throw new ActionError('VALIDATION', `Product ${p.id} has no default price; pass unitAmountMinor`);
      if (price.currency !== currency) throw new ActionError('VALIDATION', `Default price is in ${price.currency} but the order is in ${currency}; pass unitAmountMinor`);
      unit = price.amountMinor;
    }
  } else if (unit === undefined || !description) {
    throw new ActionError('VALIDATION', 'Custom lines need description and unitAmountMinor');
  }
  return { id: nextSubId('li', existing), productId: spec.productId ?? null, description: description ?? '', quantity: spec.quantity, unitAmountMinor: unit ?? 0 };
}

/** Recompute subtotal, coupon discount, tax and total for a set of lines. */
function totals(ctx: Ctx, o: Order, lines: Line[], address: Order['shippingAddress']): Pick<Order, 'lineItems' | 'subtotal' | 'discountMinor' | 'taxMinor' | 'total'> {
  const subtotal = subtotalOf(lines);
  let discountMinor = 0;
  if (o.couponId) {
    const cp = ctx.store.c('coupons').get(o.couponId);
    if (cp) discountMinor = checkCoupon(ctx, cp, { lineItems: lines, currency: o.currency }, false).discountMinor;
  }
  const tax = calculateTax(ctx, { contactId: o.contactId, lineItems: lines, discountMinor, currency: o.currency, shippingAddress: address });
  return { lineItems: lines, subtotal, discountMinor, taxMinor: tax.exclusiveTaxMinor, total: subtotal - discountMinor + tax.exclusiveTaxMinor };
}

const requireDraft = (o: Order): void => {
  if (o.status !== 'draft') throw new ActionError('GUARD_FAILED', `Order ${o.id} is ${o.status}; only draft orders can be edited`);
};

export default defineModule({
  id: 'M32',
  key: 'orders',
  name: 'Orders',
  description: 'Track purchases and fulfillment status.',
  entity: 'orders',
  stateMachine: { draft: ['submitted', 'cancelled'], submitted: ['fulfilled', 'cancelled'], fulfilled: [], cancelled: [] },
  actions: [
    createAction({
      id: 'M32.A01', name: 'Create draft order',
      description: 'Start a draft order for a contact, optionally with line items (product + quantity; price defaults to the product default price) and a shipping address. Totals are computed from the lines.',
      synonyms: ['new order', 'start an order for', 'open a cart', 'raise a sales order'],
      overlapGroup: 'create', useWhen: 'Creating a purchase order for a customer. Not for quotes or invoices.',
      needs: ['M01.A03', 'M25.A03'],
      entity: 'orders',
      input: z.object({
        contactId: z.string(), currency: z.string().length(3).default('USD'),
        lineItems: z.array(lineIn).max(100).optional(), shippingAddress: addressIn.optional(),
      }),
      refs: { contactId: 'contacts' },
      validate: (i, ctx) => {
        // Dry-run line building so product / price errors surface before any write.
        const lines: Line[] = [];
        for (const l of i.lineItems ?? []) lines.push(buildLine(ctx, l, i.currency, lines.map((x) => x.id)));
      },
      build: (i, ctx) => {
        const lines: Line[] = [];
        for (const l of i.lineItems ?? []) lines.push(buildLine(ctx, l, i.currency, lines.map((x) => x.id)));
        const base = { contactId: i.contactId, currency: i.currency } as Order;
        const t = totals(ctx, base, lines, i.shippingAddress ?? null);
        return {
          number: `ORD-${3000 + ctx.store.c('orders').count()}`, contactId: i.contactId, status: 'draft' as const,
          shippingAddress: i.shippingAddress ?? null, couponId: null, currency: i.currency, submittedAt: null, fulfilledAt: null, ...t,
        };
      },
    }),

    getAction({
      id: 'M32.A02', name: 'Get order details',
      description: 'Fetch one order by id with lines, totals, coupon, address and status.',
      synonyms: ['show order', 'order info', 'what is in order'],
      overlapGroup: 'get', useWhen: 'The record is an order.', needs: ['M32.A03'], entity: 'orders',
    }),

    searchAction({
      id: 'M32.A03', name: 'Search orders',
      description: 'Find orders by number, contact, status, total range, coupon, product or creation window.',
      synonyms: ['list orders', 'orders for customer', 'unfulfilled orders', 'recent purchases'],
      overlapGroup: 'search', useWhen: 'Looking for orders. For invoices use Search invoices.', entity: 'orders',
      textFields: ['number'],
      filters: {
        status: eq('status', status), statuses: inList('status', z.array(status)),
        contactIds: inList('contactId', z.array(z.string())), couponId: eq('couponId', z.string()),
        minTotalMinor: gte('total', z.number().int()), maxTotalMinor: lte('total', z.number().int()),
        createdFrom: gte('createdAt', iso), createdTo: lte('createdAt', iso),
        productId: derived(z.string(), (r, id) => (r.lineItems as Line[]).some((l) => l.productId === id)),
      },
      defaultSort: (a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id),
    }),

    patchAction({
      id: 'M32.A04', name: 'Add order line item',
      description: 'Add a product (or custom) line to a draft order and recompute subtotal, discount, tax and total.',
      synonyms: ['add product to order', 'put item in cart', 'add another item'],
      needs: ['M25.A03'], entity: 'orders',
      input: z.object({ id: z.string() }).extend(lineIn.shape),
      guard: (o, i, ctx) => { requireDraft(o); buildLine(ctx, i, o.currency, o.lineItems.map((l) => l.id)); },
      apply: (o, i, ctx) => totals(ctx, o, [...o.lineItems, buildLine(ctx, i, o.currency, o.lineItems.map((l) => l.id))], o.shippingAddress),
    }),

    patchAction({
      id: 'M32.A05', name: 'Update order quantity',
      description: 'Change the quantity of a line on a draft order (quantity 0 removes the line) and recompute totals.',
      synonyms: ['change quantity', 'make it 3 of them', 'remove item from order'],
      entity: 'orders',
      input: z.object({ id: z.string(), lineItemId: z.string(), quantity: z.number().int().min(0).max(10000) }),
      guard: (o, i) => {
        requireDraft(o);
        if (!o.lineItems.some((l) => l.id === i.lineItemId)) throw new ActionError('NOT_FOUND', `Line ${i.lineItemId} is not on order ${o.id}`);
      },
      apply: (o, i, ctx) => {
        const lines = o.lineItems.flatMap((l) => (l.id !== i.lineItemId ? [l] : i.quantity === 0 ? [] : [{ ...l, quantity: i.quantity }]));
        return totals(ctx, o, lines, o.shippingAddress);
      },
    }),

    patchAction({
      id: 'M32.A06', name: 'Set order shipping address',
      description: 'Set the shipping address on a draft or submitted order. On a draft, tax is recomputed for the new region.',
      synonyms: ['ship to', 'change delivery address', 'update address on order'],
      entity: 'orders',
      input: z.object({ id: z.string(), shippingAddress: addressIn }),
      guard: (o) => {
        if (o.status !== 'draft' && o.status !== 'submitted') throw new ActionError('GUARD_FAILED', `Order ${o.id} is ${o.status}; address can no longer change`);
      },
      apply: (o, i, ctx) => (o.status === 'draft' ? { shippingAddress: i.shippingAddress, ...totals(ctx, o, o.lineItems, i.shippingAddress) } : { shippingAddress: i.shippingAddress }),
    }),

    patchAction({
      id: 'M32.A07', name: 'Apply coupon to order',
      description: 'Apply a coupon to a draft order using the same validation as Validate coupon for order; fails with GUARD_FAILED and the reason if invalid. Replaces any coupon already applied. The redemption is counted on submit.',
      synonyms: ['use promo code on order', 'add discount code', 'redeem coupon'],
      kind: 'link', needs: ['M31.A03'], entity: 'orders',
      input: z.object({ id: z.string(), couponId: z.string() }),
      refs: { couponId: 'coupons' },
      guard: (o, i, ctx) => {
        requireDraft(o);
        const r = checkCoupon(ctx, ctx.store.c('coupons').require(i.couponId), o);
        if (!r.valid) throw new ActionError('GUARD_FAILED', `Coupon cannot be applied: ${r.reason}`, { reason: r.reason });
      },
      apply: (o, i, ctx) => ({ couponId: i.couponId, ...totals(ctx, { ...o, couponId: i.couponId }, o.lineItems, o.shippingAddress) }),
    }),

    transitionAction({
      id: 'M32.A08', name: 'Submit order',
      description: 'Submit a draft order for processing. Needs at least one line and, if any line is a physical product (inventory-tracked), a shipping address. Re-validates the coupon and counts its redemption.',
      synonyms: ['place order', 'checkout', 'confirm order', 'finalise order'],
      entity: 'orders', to: 'submitted', from: ['draft'],
      guard: (o, _i, ctx) => {
        if (o.lineItems.length === 0) throw new ActionError('GUARD_FAILED', `Order ${o.id} has no line items`);
        if (!o.shippingAddress && o.lineItems.some((l) => isPhysical(ctx, l))) throw new ActionError('GUARD_FAILED', `Order ${o.id} contains physical products and needs a shipping address`);
        if (o.couponId) {
          const r = checkCoupon(ctx, ctx.store.c('coupons').require(o.couponId), o);
          if (!r.valid) throw new ActionError('GUARD_FAILED', `Coupon on this order is no longer valid: ${r.reason}`, { reason: r.reason });
        }
      },
      extra: (o, _i, ctx) => {
        if (o.couponId) {
          const cp = ctx.store.c('coupons').require(o.couponId);
          ctx.store.c('coupons').update(cp.id, { redemptions: cp.redemptions + 1 });
        }
        return { submittedAt: ctx.clock.now().toISOString() };
      },
    }),

    transitionAction({
      id: 'M32.A09', name: 'Cancel order',
      description: 'Cancel a draft or submitted order (not once fulfilled). The order is kept with status cancelled; a counted coupon redemption is released.',
      synonyms: ['void order', 'abort purchase', 'call off order'],
      overlapGroup: 'cancel', useWhen: 'The thing to cancel is an order, not a task, appointment, subscription or payment request.',
      entity: 'orders', to: 'cancelled', from: ['draft', 'submitted'], risk: 'destructive',
      extra: (o, _i, ctx) => {
        if (o.status === 'submitted' && o.couponId) {
          const cp = ctx.store.c('coupons').get(o.couponId);
          if (cp && cp.redemptions > 0) ctx.store.c('coupons').update(cp.id, { redemptions: cp.redemptions - 1 });
        }
        return {};
      },
    }),

    transitionAction({
      id: 'M32.A10', name: 'Mark order fulfilled',
      description: 'Mark a submitted order as fulfilled (shipped/delivered). Only submitted orders can be fulfilled.',
      synonyms: ['order shipped', 'complete delivery', 'fulfil order', 'mark as delivered'],
      entity: 'orders', to: 'fulfilled', from: ['submitted'],
      extra: (_o, _i, ctx) => ({ fulfilledAt: ctx.clock.now().toISOString() }),
    }),
  ],
});
