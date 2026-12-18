import { z } from 'zod';
import { address, baseShape, currency, iso, isoOrNull, lineItem, money, rid, ridOrNull } from './common.ts';

export const productSchema = z.object({
  ...baseShape,
  name: z.string().min(1),
  description: z.string(),
  sku: z.string().nullable(),
  inventory: z.number().int().nonnegative(),
  trackInventory: z.boolean(),
  variants: z.array(z.object({ id: rid, name: z.string(), sku: z.string(), inventory: z.number().int().nonnegative() })),
  taxCategory: z.string().nullable(),
  defaultPriceId: ridOrNull,
  archived: z.boolean(),
});

export const priceSchema = z.object({
  ...baseShape,
  productId: rid,
  label: z.string(),
  amountMinor: money,
  currency,
  interval: z.enum(['one_time', 'day', 'week', 'month', 'year']),
  trialDays: z.number().int().nonnegative().nullable(),
  archived: z.boolean(),
});

export const quoteSchema = z.object({
  ...baseShape,
  number: z.string(),
  contactId: rid,
  companyId: ridOrNull,
  status: z.enum(['draft', 'sent', 'accepted', 'declined', 'expired', 'converted']),
  lineItems: z.array(lineItem),
  discountMinor: money,
  subtotal: money,
  total: money,
  currency,
  expiresAt: isoOrNull,
  sentAt: isoOrNull,
  acceptedAt: isoOrNull,
  invoiceId: ridOrNull,
});

export const invoiceSchema = z.object({
  ...baseShape,
  number: z.string(),
  contactId: rid,
  companyId: ridOrNull,
  status: z.enum(['draft', 'issued', 'paid', 'void']),
  lineItems: z.array(lineItem),
  subtotal: money,
  discountMinor: money,
  taxMinor: money,
  total: money,
  amountPaid: money,
  currency,
  dueDate: isoOrNull,
  issuedAt: isoOrNull,
  paidAt: isoOrNull,
  voidedAt: isoOrNull,
  quoteId: ridOrNull,
});

export const paymentSchema = z.object({
  ...baseShape,
  contactId: rid,
  amountMinor: money,
  currency,
  method: z.enum(['card', 'upi', 'bank_transfer', 'cash']),
  status: z.enum(['pending', 'succeeded', 'failed', 'refunded']),
  failureReason: z.string().nullable(),
  paymentRequestId: ridOrNull,
  orderId: ridOrNull,
  allocations: z.array(z.object({ invoiceId: rid, amountMinor: money })),
  receiptNumber: z.string().nullable(),
  paidAt: isoOrNull,
});

export const paymentRequestSchema = z.object({
  ...baseShape,
  contactId: rid,
  invoiceId: ridOrNull,
  amountMinor: money,
  currency,
  status: z.enum(['pending', 'paid', 'cancelled', 'expired']),
  dueAt: isoOrNull,
});

export const subscriptionSchema = z.object({
  ...baseShape,
  contactId: rid,
  priceId: rid,
  quantity: z.number().int().positive(),
  status: z.enum(['trialing', 'active', 'paused', 'past_due', 'cancelled']),
  trialEnd: isoOrNull,
  currentPeriodStart: iso,
  currentPeriodEnd: iso,
  cancelledAt: isoOrNull,
});

export const couponSchema = z.object({
  ...baseShape,
  code: z.string().min(1),
  description: z.string(),
  discountType: z.enum(['percent', 'fixed']),
  discountValue: z.number().nonnegative(),
  currency: currency.nullable(),
  validFrom: isoOrNull,
  validUntil: isoOrNull,
  redemptionLimit: z.number().int().positive().nullable(),
  redemptions: z.number().int().nonnegative(),
  productIds: z.array(rid),
  active: z.boolean(),
});

export const orderSchema = z.object({
  ...baseShape,
  number: z.string(),
  contactId: rid,
  status: z.enum(['draft', 'submitted', 'fulfilled', 'cancelled']),
  lineItems: z.array(lineItem),
  shippingAddress: address.nullable(),
  couponId: ridOrNull,
  subtotal: money,
  discountMinor: money,
  taxMinor: money,
  total: money,
  currency,
  submittedAt: isoOrNull,
  fulfilledAt: isoOrNull,
});

export const refundSchema = z.object({
  ...baseShape,
  paymentId: rid,
  orderId: ridOrNull,
  amountMinor: money,
  currency,
  reason: z.string(),
  status: z.enum(['requested', 'approved', 'rejected', 'executed']),
  executedAt: isoOrNull,
});

export const taxRuleSchema = z.object({
  ...baseShape,
  name: z.string().min(1),
  ratePercent: z.number().min(0).max(100),
  region: z.string(),
  productTaxCategory: z.string().nullable(),
  inclusive: z.boolean(),
  active: z.boolean(),
});

export const taxExemptionSchema = z.object({
  ...baseShape,
  contactId: rid,
  reason: z.string(),
  certificateNumber: z.string(),
  validUntil: isoOrNull,
});
