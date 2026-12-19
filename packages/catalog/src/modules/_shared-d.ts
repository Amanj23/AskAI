/** Shared helpers for modules M31-M40 (coupons, orders, tax, content). */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import type { HandlerContext } from '@askai/core';
import type { EntityTypes, Store } from '@askai/store';

type Ctx = HandlerContext<Store>;
type Coupon = EntityTypes['coupons'];
type LineItem = EntityTypes['orders']['lineItems'][number];

export const iso = z.string().describe('ISO-8601 date-time');
export const seoInput = z.object({
  title: z.string().max(120),
  description: z.string().max(320),
  keywords: z.array(z.string().max(60)).max(20),
});

export const lineTotal = (l: LineItem): number => l.quantity * l.unitAmountMinor;
export const subtotalOf = (lines: LineItem[]): number => lines.reduce((s, l) => s + lineTotal(l), 0);

/** Next id like `<prefix>_<n>` unique among existing ids (for embedded sub-records). */
export function nextSubId(prefix: string, existing: string[]): string {
  let n = existing.length + 1;
  while (existing.includes(`${prefix}_${n}`)) n += 1;
  return `${prefix}_${n}`;
}

/** True when `next` is exactly a permutation of `current` (same ids, no extras, no duplicates). */
export function assertPermutation(current: string[], next: string[], what: string): void {
  const a = new Set(current);
  const b = new Set(next);
  if (b.size !== next.length) throw new ActionError('VALIDATION', `Duplicate ids in new ${what} order`);
  const missing = current.filter((x) => !b.has(x));
  const extra = next.filter((x) => !a.has(x));
  if (missing.length > 0 || extra.length > 0 || next.length !== current.length) {
    throw new ActionError('VALIDATION', `New ${what} order must contain exactly the existing ids`, { missing, extra });
  }
}

export function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/* ------------------------------ coupons ------------------------------ */

export interface CouponCheck { valid: boolean; reason: string | null; discountMinor: number }

/**
 * Definition of a valid coupon for an order (D-09):
 * active, inside its validity window (inclusive), redemptions < limit, currency matches for fixed coupons,
 * and, when restricted to products, at least one line is for an eligible product (discount applies to eligible lines only).
 * `checkUsage` is false when recomputing the discount of an order that already holds the coupon.
 */
export function checkCoupon(ctx: Ctx, coupon: Coupon, order: { lineItems: LineItem[]; currency: string }, checkUsage = true): CouponCheck {
  const fail = (reason: string): CouponCheck => ({ valid: false, reason, discountMinor: 0 });
  const now = ctx.clock.now().getTime();
  if (checkUsage) {
    if (!coupon.active) return fail('Coupon is deactivated');
    if (coupon.validFrom && Date.parse(coupon.validFrom) > now) return fail(`Coupon is not valid until ${coupon.validFrom}`);
    if (coupon.validUntil && Date.parse(coupon.validUntil) < now) return fail(`Coupon expired on ${coupon.validUntil}`);
    if (coupon.redemptionLimit !== null && coupon.redemptions >= coupon.redemptionLimit) return fail('Coupon redemption limit reached');
  }
  if (coupon.discountType === 'fixed' && coupon.currency && coupon.currency !== order.currency) {
    return fail(`Coupon is in ${coupon.currency} but the order is in ${order.currency}`);
  }
  const eligible = coupon.productIds.length === 0 ? order.lineItems : order.lineItems.filter((l) => l.productId !== null && coupon.productIds.includes(l.productId));
  if (eligible.length === 0) return fail('No line in the order is for a product this coupon applies to');
  const base = subtotalOf(eligible);
  const raw = coupon.discountType === 'percent' ? Math.round((base * coupon.discountValue) / 100) : Math.round(coupon.discountValue);
  return { valid: true, reason: null, discountMinor: Math.min(base, raw) };
}

/* ------------------------------- tax --------------------------------- */

const US_STATES: Record<string, string> = {
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO', connecticut: 'CT', delaware: 'DE', florida: 'FL',
  georgia: 'GA', hawaii: 'HI', idaho: 'ID', illinois: 'IL', indiana: 'IN', iowa: 'IA', kansas: 'KS', kentucky: 'KY', louisiana: 'LA', maine: 'ME',
  maryland: 'MD', massachusetts: 'MA', michigan: 'MI', minnesota: 'MN', mississippi: 'MS', missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV',
  'new hampshire': 'NH', 'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY', 'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH',
  oklahoma: 'OK', oregon: 'OR', pennsylvania: 'PA', 'rhode island': 'RI', 'south carolina': 'SC', 'south dakota': 'SD', tennessee: 'TN', texas: 'TX',
  utah: 'UT', vermont: 'VT', virginia: 'VA', washington: 'WA', 'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY',
};

/** Region codes an address can match, most specific first: ["US-CA", "US"]. */
export function regionCandidates(address: { state: string; country: string } | null): string[] {
  if (!address) return [];
  const country = address.country.trim().toUpperCase();
  const st = address.state.trim();
  const code = st.length <= 3 ? st.toUpperCase() : (country === 'US' || country === 'USA' ? US_STATES[st.toLowerCase()] : undefined);
  const c = country === 'USA' ? 'US' : country;
  return code ? [`${c}-${code}`, c] : [c];
}

/** True when the contact holds a tax exemption certificate that has not expired (validUntil null = never). */
export function isTaxExempt(ctx: Ctx, contactId: string): boolean {
  const now = ctx.clock.now().getTime();
  return ctx.store.c('taxExemptions').count((e) => e.contactId === contactId && (e.validUntil === null || Date.parse(e.validUntil) > now)) > 0;
}

/** Tax engine (D-09). One rule applies per line: category-specific beats generic, then the most specific region. */
export interface TaxLine {
  lineItemId: string; productId: string | null; description: string; taxCategory: string | null;
  ruleId: string | null; ruleName: string | null; ratePercent: number; inclusive: boolean;
  taxableMinor: number; taxMinor: number; totalWithTaxMinor: number;
}
export interface TaxResult {
  region: string | null; currency: string; exempt: boolean; lines: TaxLine[];
  totalTaxMinor: number; /** tax that must be added on top of prices */ exclusiveTaxMinor: number; inclusiveTaxMinor: number;
}
export interface TaxableOrder {
  contactId: string; lineItems: LineItem[]; discountMinor: number; currency: string;
  shippingAddress: { state: string; country: string } | null;
}

export function calculateTax(ctx: Ctx, order: TaxableOrder, regionOverride?: string): TaxResult {
  const candidates = regionOverride ? [regionOverride.toUpperCase(), regionOverride.toUpperCase().split('-')[0]!] : regionCandidates(order.shippingAddress);
  const region = candidates[0] ?? null;
  const exempt = isTaxExempt(ctx, order.contactId);
  const rules = ctx.store.c('taxRules').find((r) => r.active && candidates.includes(r.region.toUpperCase()));
  const subtotal = subtotalOf(order.lineItems);
  let allocated = 0;
  const lines = order.lineItems.map((l, i): TaxLine => {
    const gross = lineTotal(l);
    const share = i === order.lineItems.length - 1 ? order.discountMinor - allocated : subtotal === 0 ? 0 : Math.round((order.discountMinor * gross) / subtotal);
    allocated += share;
    const base = Math.max(0, gross - share);
    const category = l.productId ? (ctx.store.c('products').get(l.productId)?.taxCategory ?? null) : null;
    const usable = rules.filter((r) => r.productTaxCategory === null || r.productTaxCategory === category);
    usable.sort((a, b) => (Number(b.productTaxCategory !== null) - Number(a.productTaxCategory !== null))
      || (candidates.indexOf(a.region.toUpperCase()) - candidates.indexOf(b.region.toUpperCase())) || a.id.localeCompare(b.id));
    const rule = exempt ? undefined : usable[0];
    const rate = rule?.ratePercent ?? 0;
    const inclusive = rule?.inclusive ?? false;
    const tax = rule ? Math.round(inclusive ? base - base / (1 + rate / 100) : (base * rate) / 100) : 0;
    return {
      lineItemId: l.id, productId: l.productId, description: l.description, taxCategory: category,
      ruleId: rule?.id ?? null, ruleName: rule?.name ?? null, ratePercent: rate, inclusive,
      taxableMinor: base, taxMinor: tax, totalWithTaxMinor: base + (inclusive ? 0 : tax),
    };
  });
  const exclusiveTaxMinor = lines.filter((l) => !l.inclusive).reduce((s, l) => s + l.taxMinor, 0);
  const inclusiveTaxMinor = lines.filter((l) => l.inclusive).reduce((s, l) => s + l.taxMinor, 0);
  return { region, currency: order.currency, exempt, lines, totalTaxMinor: exclusiveTaxMinor + inclusiveTaxMinor, exclusiveTaxMinor, inclusiveTaxMinor };
}

/* ------------------------------ refunds ------------------------------ */

export interface RefundBalance { paymentId: string; paymentAmountMinor: number; executedMinor: number; approvedMinor: number; refundableMinor: number; currency: string }

/** Refundable balance = payment amount - refunds already executed or approved (requested/rejected do not reserve money). */
export function refundBalance(ctx: Ctx, paymentId: string): RefundBalance {
  const p = ctx.store.c('payments').require(paymentId);
  const rs = ctx.store.c('refunds').find((r) => r.paymentId === paymentId);
  const executedMinor = rs.filter((r) => r.status === 'executed').reduce((s, r) => s + r.amountMinor, 0);
  const approvedMinor = rs.filter((r) => r.status === 'approved').reduce((s, r) => s + r.amountMinor, 0);
  return { paymentId, paymentAmountMinor: p.amountMinor, executedMinor, approvedMinor, refundableMinor: Math.max(0, p.amountMinor - executedMinor - approvedMinor), currency: p.currency };
}
