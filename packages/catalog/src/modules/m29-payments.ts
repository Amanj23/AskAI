/**
 * M29 Payments. Catalog: "Track payment attempts and invoice settlement."
 * A payment may be allocated across invoices: sum(allocations) <= payment amount, and each allocation <= the invoice balance.
 * Invoice.amountPaid always equals the allocations applied to it; an invoice is paid exactly when amountPaid >= total.
 * There is no real payment processor: "record simulated payment" writes the outcome and an outbox item.
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import type { HandlerContext } from '@askai/core';
import { ENTITIES } from '@askai/store';
import type { EntityTypes, Store } from '@askai/store';
import {
  defineModule, getAction, searchAction, createAction, transitionAction, customAction, assertRef, emitExternal, eq, inList, gte, lte, derived,
} from '../factories/index.ts';
import { iso, currencyCode, minor, nextNumber, balanceOf } from './_shared-m21-30.ts';

type Payment = EntityTypes['payments'];
type Invoice = EntityTypes['invoices'];
type Ctx = HandlerContext<Store>;

const paymentOut = ENTITIES.payments.schema;
/** A payment plus the state of the invoice it was just (de)allocated against. */
const paymentWithInvoice = paymentOut.extend({
  invoice: ENTITIES.invoices.schema.pick({ id: true, status: true, amountPaid: true }).extend({ balanceMinor: z.number() }),
});
const methodEnum = z.enum(['card', 'upi', 'bank_transfer', 'cash']);
const allocatedOf = (p: Payment): number => p.allocations.reduce((s, a) => s + a.amountMinor, 0);

/** The payer must be the invoice contact, or share its company. */
function assertSamePayer(ctx: Ctx, contactId: string, inv: Invoice): void {
  if (contactId === inv.contactId) return;
  const payer = ctx.store.c('contacts').get(contactId);
  if (payer?.companyId && payer.companyId === inv.companyId) return;
  throw new ActionError('GUARD_FAILED', `Contact ${contactId} is not the customer of invoice ${inv.number} (${inv.contactId})`);
}

function assertPayable(inv: Invoice): void {
  if (inv.status !== 'issued') throw new ActionError('GUARD_FAILED', `Invoice ${inv.number} is ${inv.status}; only issued invoices can receive payments`);
  if (balanceOf(inv) <= 0) throw new ActionError('GUARD_FAILED', `Invoice ${inv.number} has no outstanding balance`);
}

/** Adds an allocation to a payment and applies it to the invoice (marks it paid when fully covered). Validation is the caller's job. */
function applyAllocation(ctx: Ctx, payment: Payment, inv: Invoice, amount: number): { payment: Payment; invoice: Invoice } {
  const existing = payment.allocations.find((a) => a.invoiceId === inv.id);
  const allocations = existing
    ? payment.allocations.map((a) => (a.invoiceId === inv.id ? { ...a, amountMinor: a.amountMinor + amount } : a))
    : [...payment.allocations, { invoiceId: inv.id, amountMinor: amount }];
  const amountPaid = inv.amountPaid + amount;
  const paidNow = amountPaid >= inv.total;
  const invoice = ctx.store.c('invoices').update(inv.id, { amountPaid, ...(paidNow ? { status: 'paid' as const, paidAt: ctx.clock.now().toISOString() } : {}) }).after!;
  return { payment: ctx.store.c('payments').update(payment.id, { allocations }).after!, invoice };
}

function validateAllocation(ctx: Ctx, payment: Payment, inv: Invoice, amount: number): void {
  if (payment.status !== 'succeeded') throw new ActionError('GUARD_FAILED', `Payment ${payment.id} is ${payment.status}; only succeeded payments can be allocated`);
  assertPayable(inv);
  if (payment.currency !== inv.currency) throw new ActionError('GUARD_FAILED', `Currency mismatch: payment is ${payment.currency}, invoice is ${inv.currency}`);
  assertSamePayer(ctx, payment.contactId, inv);
  const free = payment.amountMinor - allocatedOf(payment);
  if (amount > free) throw new ActionError('GUARD_FAILED', `Allocation ${amount} exceeds the unallocated part of payment ${payment.id} (${free})`, { unallocated: free });
  if (amount > balanceOf(inv)) throw new ActionError('GUARD_FAILED', `Allocation ${amount} exceeds the balance of invoice ${inv.number} (${balanceOf(inv)})`, { balance: balanceOf(inv) });
}

export default defineModule({
  id: 'M29',
  key: 'payments',
  name: 'Payments',
  description: 'Track payment attempts and invoice settlement.',
  entity: 'payments',
  actions: [
    createAction({
      id: 'M29.A01', name: 'Create payment request',
      description: 'Ask a contact to pay: for an issued invoice (amount defaults to the balance and cannot exceed it) or for a free-standing amount with currency. Only one pending request per invoice.',
      synonyms: ['request payment', 'send a payment link', 'ask the customer to pay', 'collect money'],
      overlapGroup: 'create',
      useWhen: 'Asking for payment. To log money already received use Record simulated payment.',
      needs: ['M28.A03', 'M01.A03'],
      entity: 'paymentRequests',
      input: z.object({
        contactId: z.string().optional().describe('contacts id; defaults to the invoice contact'),
        invoiceId: z.string().optional().describe('invoices id'),
        amountMinor: minor.positive().optional().describe('defaults to the invoice balance'),
        currency: currencyCode.optional().describe('required without an invoice'),
        dueAt: iso.optional(),
      }),
      refs: { contactId: 'contacts', invoiceId: 'invoices' },
      validate: (input, ctx) => {
        resolveRequest(input, ctx);
      },
      build: (input, ctx) => {
        const r = resolveRequest(input, ctx);
        return { contactId: r.contactId, invoiceId: input.invoiceId ?? null, amountMinor: r.amountMinor, currency: r.currency, status: 'pending' as const, dueAt: input.dueAt ?? r.dueAt };
      },
    }),

    getAction({
      id: 'M29.A02', name: 'Get payment request',
      description: 'Fetch one payment request by id with its amount, invoice link and status.',
      synonyms: ['show payment request', 'payment link status', 'request details'],
      overlapGroup: 'get',
      useWhen: 'You know a payment request id. For a payment itself use Get payment details.',
      entity: 'paymentRequests',
    }),

    transitionAction({
      id: 'M29.A03', name: 'Cancel unpaid payment request',
      description: 'Cancel a pending payment request. Paid, expired and already cancelled requests cannot be cancelled.',
      synonyms: ['withdraw payment request', 'void the payment link', 'stop asking for payment'],
      overlapGroup: 'cancel',
      useWhen: 'The thing to cancel is a pending payment request, not an invoice, subscription or appointment.',
      entity: 'paymentRequests', to: 'cancelled', from: ['pending'], risk: 'destructive',
    }),

    customAction({
      id: 'M29.A04', name: 'Record simulated payment',
      description: 'Simulate a customer payment attempt (no real processor). Give a payment request, an invoice, or contact + amount + currency. outcome succeeded (default) stamps a receipt number, marks a covered request paid and auto-allocates to the invoice (paying it off when fully covered); outcome failed records a failure reason and changes nothing else. Writes a payment outbox item, so it is external.',
      synonyms: ['log a payment', 'customer paid', 'mark as paid', 'take a payment', 'simulate a card charge'],
      needs: ['M28.A03', 'M29.A01'],
      kind: 'create', risk: 'external', entity: 'payments', idempotent: true,
      input: z.object({
        method: methodEnum,
        outcome: z.enum(['succeeded', 'failed']).default('succeeded'),
        failureReason: z.string().min(1).max(200).optional().describe('for failed payments, e.g. card_declined'),
        paymentRequestId: z.string().optional(),
        invoiceId: z.string().optional(),
        contactId: z.string().optional(),
        amountMinor: minor.positive().optional().describe('defaults to the request amount or the invoice balance'),
        currency: currencyCode.optional(),
      }),
      output: paymentOut,
      handler: (input, ctx) => {
        const key = ctx.idempotencyKey;
        if (key !== undefined) {
          const existingId = ctx.store.idempotency.get(key);
          const existing = existingId === undefined ? undefined : ctx.store.c('payments').get(existingId);
          if (existing) return existing;
        }
        const request = input.paymentRequestId ? assertRef(ctx.store, 'paymentRequests', input.paymentRequestId) : undefined;
        if (request && request.status !== 'pending') throw new ActionError('GUARD_FAILED', `Payment request ${request.id} is ${request.status}, not pending`);
        const invoiceId = input.invoiceId ?? request?.invoiceId ?? undefined;
        if (request?.invoiceId && input.invoiceId && request.invoiceId !== input.invoiceId) throw new ActionError('VALIDATION', 'invoiceId does not match the payment request');
        const inv = invoiceId ? assertRef(ctx.store, 'invoices', invoiceId) : undefined;
        if (inv) assertPayable(inv);
        const contactId = input.contactId ?? request?.contactId ?? inv?.contactId;
        if (!contactId) throw new ActionError('VALIDATION', 'Provide paymentRequestId, invoiceId or contactId');
        assertRef(ctx.store, 'contacts', contactId);
        if (request && contactId !== request.contactId) throw new ActionError('VALIDATION', 'contactId does not match the payment request');
        if (inv) assertSamePayer(ctx, contactId, inv);
        const currency = input.currency ?? request?.currency ?? inv?.currency;
        if (!currency) throw new ActionError('VALIDATION', 'currency is required');
        if (request && currency !== request.currency) throw new ActionError('VALIDATION', `Currency mismatch with the payment request (${request.currency})`);
        if (inv && currency !== inv.currency) throw new ActionError('VALIDATION', `Currency mismatch with invoice ${inv.number} (${inv.currency})`);
        const amount = input.amountMinor ?? (request ? request.amountMinor : inv ? balanceOf(inv) : undefined);
        if (amount === undefined) throw new ActionError('VALIDATION', 'amountMinor is required without a request or invoice');
        if (request && amount > request.amountMinor) throw new ActionError('GUARD_FAILED', `Amount ${amount} exceeds the payment request (${request.amountMinor})`);
        const failed = input.outcome === 'failed';
        const now = ctx.clock.now().toISOString();
        let payment = ctx.store.c('payments').insert({
          contactId, amountMinor: amount, currency, method: input.method, status: failed ? 'failed' : 'succeeded',
          failureReason: failed ? (input.failureReason ?? 'declined') : null, paymentRequestId: request?.id ?? null, orderId: null, allocations: [],
          receiptNumber: failed ? null : nextNumber(ctx.store.c('payments').all().flatMap((p) => (p.receiptNumber ? [p.receiptNumber] : [])), 'RCT', 5000),
          paidAt: failed ? null : now,
        });
        if (!failed) {
          if (request && amount >= request.amountMinor) ctx.store.c('paymentRequests').update(request.id, { status: 'paid' });
          if (inv) payment = applyAllocation(ctx, payment, inv, Math.min(amount, balanceOf(inv))).payment;
        }
        emitExternal(ctx, 'payment', { paymentId: payment.id, amountMinor: amount, currency, status: payment.status });
        if (key !== undefined) ctx.store.idempotency.set(key, payment.id);
        return payment;
      },
    }),

    getAction({
      id: 'M29.A05', name: 'Get payment details',
      description: 'Fetch one payment by id with its amount, method, status, receipt number and invoice allocations.',
      synonyms: ['show payment', 'payment info', 'open transaction'],
      overlapGroup: 'get',
      useWhen: 'You know a payment id. For a payment request use Get payment request.',
      entity: 'payments',
    }),

    searchAction({
      id: 'M29.A06', name: 'Search payments',
      description: 'Find payments by contact, status, method, currency, amount range, paid-date window, allocated invoice, order, receipt text, or unallocated (succeeded with money not yet applied to an invoice).',
      synonyms: ['list payments', 'find transactions', 'failed payments', 'what did they pay'],
      overlapGroup: 'search',
      useWhen: 'Looking for payments. For invoices use Search invoices.',
      entity: 'payments',
      textFields: ['receiptNumber'],
      filters: {
        contactIds: inList('contactId', z.array(z.string())),
        statuses: inList('status', z.array(z.enum(['pending', 'succeeded', 'failed', 'refunded']))),
        methods: inList('method', z.array(methodEnum)),
        currency: eq('currency', z.string().length(3)),
        orderId: eq('orderId', z.string()),
        minAmount: gte('amountMinor', minor),
        maxAmount: lte('amountMinor', minor),
        paidFrom: gte('paidAt', iso),
        paidTo: lte('paidAt', iso),
        invoiceId: derived(z.string().describe('payments allocated to this invoice'), (r, v) => (r as unknown as Payment).allocations.some((a) => a.invoiceId === v)),
        unallocated: derived(z.boolean().describe('true = succeeded with unapplied money'), (r, v) => {
          const p = r as unknown as Payment;
          return (p.status === 'succeeded' && allocatedOf(p) < p.amountMinor) === v;
        }),
      },
      defaultSort: (a, b) => (b.paidAt ?? b.createdAt).localeCompare(a.paidAt ?? a.createdAt) || a.id.localeCompare(b.id),
    }),

    customAction({
      id: 'M29.A07', name: 'Allocate payment to invoice',
      description: 'Apply (part of) a succeeded payment to an issued invoice. Amount defaults to the smaller of the payment\'s unallocated money and the invoice balance, and may not exceed either. The invoice becomes paid when its balance reaches zero.',
      synonyms: ['apply payment to invoice', 'match payment with invoice', 'settle an invoice with this payment', 'reconcile'],
      needs: ['M29.A06', 'M28.A03'],
      kind: 'link', risk: 'write', entity: 'payments',
      input: z.object({ paymentId: z.string(), invoiceId: z.string(), amountMinor: minor.positive().optional() }),
      output: paymentWithInvoice,
      handler: (input, ctx) => {
        const payment = assertRef(ctx.store, 'payments', input.paymentId);
        const inv = assertRef(ctx.store, 'invoices', input.invoiceId);
        const amount = input.amountMinor ?? Math.min(payment.amountMinor - allocatedOf(payment), balanceOf(inv));
        if (amount <= 0) throw new ActionError('GUARD_FAILED', `Nothing to allocate: payment ${payment.id} is fully allocated or invoice ${inv.number} has no balance`);
        validateAllocation(ctx, payment, inv, amount);
        const r = applyAllocation(ctx, payment, inv, amount);
        return { ...r.payment, invoice: { id: r.invoice.id, status: r.invoice.status, amountPaid: r.invoice.amountPaid, balanceMinor: balanceOf(r.invoice) } };
      },
    }),

    customAction({
      id: 'M29.A08', name: 'Remove payment allocation',
      description: 'Take back an allocation of a payment from an invoice (all of it by default, or amountMinor). The invoice amountPaid drops accordingly and a paid invoice goes back to issued. The payment itself is kept.',
      synonyms: ['unapply payment', 'undo allocation', 'detach payment from invoice', 'reverse reconciliation'],
      kind: 'unlink', risk: 'destructive', entity: 'payments',
      input: z.object({ paymentId: z.string(), invoiceId: z.string(), amountMinor: minor.positive().optional().describe('defaults to the whole allocation') }),
      output: paymentWithInvoice,
      handler: (input, ctx) => {
        const payment = assertRef(ctx.store, 'payments', input.paymentId);
        const inv = assertRef(ctx.store, 'invoices', input.invoiceId);
        const alloc = payment.allocations.find((a) => a.invoiceId === inv.id);
        if (!alloc) throw new ActionError('NOT_FOUND', `Payment ${payment.id} has no allocation to invoice ${inv.number}`);
        if (inv.status === 'void') throw new ActionError('GUARD_FAILED', `Invoice ${inv.number} is void`);
        const amount = input.amountMinor ?? alloc.amountMinor;
        if (amount > alloc.amountMinor) throw new ActionError('GUARD_FAILED', `Cannot remove ${amount}; only ${alloc.amountMinor} is allocated`, { allocated: alloc.amountMinor });
        if (amount > inv.amountPaid) throw new ActionError('GUARD_FAILED', `Invoice ${inv.number} records only ${inv.amountPaid} as paid`);
        const allocations = amount === alloc.amountMinor
          ? payment.allocations.filter((a) => a.invoiceId !== inv.id)
          : payment.allocations.map((a) => (a.invoiceId === inv.id ? { ...a, amountMinor: a.amountMinor - amount } : a));
        const amountPaid = inv.amountPaid - amount;
        const invoice = ctx.store.c('invoices').update(inv.id, {
          amountPaid, ...(inv.status === 'paid' && amountPaid < inv.total ? { status: 'issued' as const, paidAt: null } : {}),
        }).after!;
        const updated = ctx.store.c('payments').update(payment.id, { allocations }).after!;
        return { ...updated, invoice: { id: invoice.id, status: invoice.status, amountPaid: invoice.amountPaid, balanceMinor: balanceOf(invoice) } };
      },
    }),

    customAction({
      id: 'M29.A09', name: 'Generate payment receipt',
      description: 'Produce the receipt for a succeeded payment: receipt number (assigned now if missing), payer, amount, date and the invoices it settled. Nothing is sent to the customer.',
      synonyms: ['make a receipt', 'give me the receipt', 'receipt for this payment', 'proof of payment'],
      kind: 'custom', risk: 'write', entity: 'payments', idempotent: true,
      input: z.object({ paymentId: z.string() }),
      output: z.object({
        paymentId: z.string(), receiptNumber: z.string(), contactId: z.string(), contactName: z.string(), amountMinor: z.number(), currency: z.string(),
        method: z.string(), paidAt: z.string(), invoices: z.array(z.object({ invoiceId: z.string(), number: z.string(), amountMinor: z.number() })),
      }),
      handler: (input, ctx) => {
        let p = assertRef(ctx.store, 'payments', input.paymentId);
        if (p.status !== 'succeeded' || !p.paidAt) throw new ActionError('GUARD_FAILED', `Payment ${p.id} is ${p.status}; receipts exist only for succeeded payments`);
        if (!p.receiptNumber) {
          p = ctx.store.c('payments').update(p.id, {
            receiptNumber: nextNumber(ctx.store.c('payments').all().flatMap((x) => (x.receiptNumber ? [x.receiptNumber] : [])), 'RCT', 5000),
          }).after!;
        }
        const contact = ctx.store.c('contacts').require(p.contactId);
        return {
          paymentId: p.id, receiptNumber: p.receiptNumber!, contactId: contact.id, contactName: `${contact.firstName} ${contact.lastName}`.trim(),
          amountMinor: p.amountMinor, currency: p.currency, method: p.method, paidAt: p.paidAt!,
          invoices: p.allocations.map((a) => ({ invoiceId: a.invoiceId, number: ctx.store.c('invoices').get(a.invoiceId)?.number ?? a.invoiceId, amountMinor: a.amountMinor })),
        };
      },
    }),

    customAction({
      id: 'M29.A10', name: 'Get payment failure details',
      description: 'Explain why a payment failed: failure reason, whether retrying with the same method is sensible, a suggested next step, and the linked request or invoice. Only for failed payments.',
      synonyms: ['why did the payment fail', 'declined payment reason', 'what went wrong with the charge'],
      kind: 'get', risk: 'read', entity: 'payments',
      input: z.object({ paymentId: z.string() }),
      output: z.object({
        paymentId: z.string(), status: z.string(), failureReason: z.string(), amountMinor: z.number(), currency: z.string(), method: z.string(), attemptedAt: z.string(),
        contactId: z.string(), paymentRequestId: z.string().nullable(), retryable: z.boolean(), suggestedAction: z.string(),
      }),
      handler: (input, ctx) => {
        const p = assertRef(ctx.store, 'payments', input.paymentId);
        if (p.status !== 'failed') throw new ActionError('GUARD_FAILED', `Payment ${p.id} is ${p.status}, not failed`);
        const reason = p.failureReason ?? 'unknown';
        const retryable = reason === 'bank_timeout' || reason === 'insufficient_funds' || reason === 'unknown';
        const suggestedAction = reason === 'expired_card' ? 'Ask the customer for a new card.'
          : reason === 'card_declined' ? 'Ask the customer to try another card or contact their bank.'
            : retryable ? 'Retry the payment, or ask the customer to use another method.' : 'Ask the customer to use another payment method.';
        return {
          paymentId: p.id, status: p.status, failureReason: reason, amountMinor: p.amountMinor, currency: p.currency, method: p.method, attemptedAt: p.createdAt,
          contactId: p.contactId, paymentRequestId: p.paymentRequestId, retryable, suggestedAction,
        };
      },
    }),
  ],
});

interface RequestFields { contactId?: string | undefined; invoiceId?: string | undefined; amountMinor?: number | undefined; currency?: string | undefined }

function resolveRequest(input: RequestFields, ctx: Ctx): { contactId: string; amountMinor: number; currency: string; dueAt: string | null } {
  if (input.invoiceId) {
    const inv = ctx.store.c('invoices').require(input.invoiceId);
    assertPayable(inv);
    const contactId = input.contactId ?? inv.contactId;
    assertSamePayer(ctx, contactId, inv);
    if (input.currency && input.currency !== inv.currency) throw new ActionError('VALIDATION', `Invoice ${inv.number} is in ${inv.currency}`);
    const amount = input.amountMinor ?? balanceOf(inv);
    if (amount > balanceOf(inv)) throw new ActionError('GUARD_FAILED', `Amount ${amount} exceeds the balance of invoice ${inv.number} (${balanceOf(inv)})`);
    if (ctx.store.c('paymentRequests').find((r) => r.invoiceId === inv.id && r.status === 'pending').length > 0) {
      throw new ActionError('CONFLICT', `Invoice ${inv.number} already has a pending payment request`);
    }
    return { contactId, amountMinor: amount, currency: inv.currency, dueAt: inv.dueDate };
  }
  if (!input.contactId) throw new ActionError('VALIDATION', 'Provide invoiceId, or contactId with amountMinor and currency');
  if (input.amountMinor === undefined || !input.currency) throw new ActionError('VALIDATION', 'amountMinor and currency are required without an invoice');
  return { contactId: input.contactId, amountMinor: input.amountMinor, currency: input.currency, dueAt: null };
}
