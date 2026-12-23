/**
 * M28 Invoices. Catalog: "Issue invoices and track outstanding balances."
 * Totals: subtotal = sum(quantity x unit amount); total = subtotal - discount + tax; balance = total - amountPaid (integer minor units).
 * Lifecycle: draft -> issued -> paid, and draft|issued -> void (only while amountPaid is 0).
 * Overdue = issued, balance > 0 and dueDate before now. daysOverdue counts calendar days in the business time zone.
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import { ENTITIES } from '@askai/store';
import type { EntityTypes } from '@askai/store';
import {
  defineModule, getAction, searchAction, createAction, customAction, assertRef, emitExternal, eq, inList, gte, lte, derived,
} from '../factories/index.ts';
import {
  iso, currencyCode, minor, lineInput, buildLine, buildLines, subtotalOf, checkDiscount, taxFor, nextNumber, nowMs, balanceOf,
  calendarDaysBetween, localDate, sendSimulatedEmail, DAY_MS, DEFAULT_PAYMENT_TERM_DAYS, type LineItem,
} from './_shared-m21-30.ts';

type Invoice = EntityTypes['invoices'];

const invOut = ENTITIES.invoices.schema;
const statusEnum = z.enum(['draft', 'issued', 'paid', 'void']);

/** Recomputes subtotal / total from lines, discount and tax. Tax is an absolute amount (minor units). */
function compute(lines: LineItem[], discountMinor: number, taxMinor: number): Pick<Invoice, 'subtotal' | 'discountMinor' | 'taxMinor' | 'total'> {
  const subtotal = subtotalOf(lines);
  checkDiscount(discountMinor, subtotal);
  return { subtotal, discountMinor, taxMinor, total: subtotal - discountMinor + taxMinor };
}

/** Keeps the effective tax rate of the invoice when its lines or discount change (the store keeps no rate, only the tax amount). */
function retax(inv: Invoice, lines: LineItem[], discountMinor: number): number {
  const oldBase = inv.subtotal - inv.discountMinor;
  if (inv.taxMinor === 0 || oldBase <= 0) return 0;
  return Math.round(((subtotalOf(lines) - discountMinor) * inv.taxMinor) / oldBase);
}

function assertDraft(inv: Invoice, what: string): void {
  if (inv.status !== 'draft') throw new ActionError('GUARD_FAILED', `Invoice ${inv.number} is ${inv.status}; ${what} only while it is a draft`);
}

function isOverdue(inv: Invoice, now: number): boolean {
  return inv.status === 'issued' && balanceOf(inv) > 0 && inv.dueDate !== null && Date.parse(inv.dueDate) < now;
}

const paymentState = (inv: Invoice): 'unpaid' | 'partially_paid' => (inv.amountPaid > 0 ? 'partially_paid' : 'unpaid');

export default defineModule({
  id: 'M28',
  key: 'invoices',
  name: 'Invoices',
  description: 'Issue invoices and track outstanding balances.',
  entity: 'invoices',
  stateMachine: { draft: ['issued', 'void'], issued: ['paid', 'void'], paid: [], void: [] },
  actions: [
    createAction({
      id: 'M28.A01', name: 'Create invoice',
      description: 'Create a draft invoice for a contact with optional line items, discount, tax rate and due date. total = subtotal - discount + tax. It is not visible to the customer until issued.',
      synonyms: ['bill a customer', 'new invoice', 'draft an invoice', 'raise an invoice'],
      overlapGroup: 'create',
      useWhen: 'Billing for agreed work. For a proposal before agreement use Create quote; to convert an accepted quote use Convert accepted quote to invoice.',
      needs: ['M01.A03', 'M25.A03'],
      entity: 'invoices',
      input: z.object({
        contactId: z.string().describe('contacts id'),
        currency: currencyCode.default('USD'),
        lineItems: z.array(lineInput).max(100).default([]),
        discountMinor: minor.nonnegative().default(0),
        taxRatePercent: z.number().min(0).max(100).default(0).describe('tax as percent of (subtotal - discount)'),
        dueDate: iso.optional(),
      }),
      refs: { contactId: 'contacts' },
      validate: (input, ctx) => {
        const lines = buildLines(ctx.store, input.lineItems, input.currency);
        const sub = subtotalOf(lines);
        checkDiscount(input.discountMinor, sub);
      },
      build: (input, ctx) => {
        const contact = ctx.store.c('contacts').require(input.contactId);
        const lines = buildLines(ctx.store, input.lineItems, input.currency);
        const tax = taxFor(subtotalOf(lines), input.discountMinor, input.taxRatePercent);
        return {
          number: nextNumber(ctx.store.c('invoices').all().map((i) => i.number), 'INV', 1001),
          contactId: contact.id, companyId: contact.companyId, status: 'draft' as const, lineItems: lines, ...compute(lines, input.discountMinor, tax),
          amountPaid: 0, currency: input.currency, dueDate: input.dueDate ?? null, issuedAt: null, paidAt: null, voidedAt: null, quoteId: null,
        };
      },
    }),

    getAction({
      id: 'M28.A02', name: 'Get invoice details',
      description: 'Fetch one invoice by id with its line items, totals, amount paid, due date and status.',
      synonyms: ['show invoice', 'open invoice', 'invoice info', 'how much is owed on this invoice'],
      overlapGroup: 'get',
      useWhen: 'You already know the invoice id.',
      entity: 'invoices',
    }),

    searchAction({
      id: 'M28.A03', name: 'Search invoices',
      description: 'Find invoices by number text, contact, company, status, currency, total range, due or issue window, quote link, hasBalance (issued with money outstanding) or overdue (past due date with a balance).',
      synonyms: ['list invoices', 'find bills', 'unpaid invoices', 'invoices for a customer'],
      overlapGroup: 'search',
      useWhen: 'Browsing or filtering invoices. For a ranked overdue list with days overdue use List overdue invoices.',
      entity: 'invoices',
      textFields: ['number'],
      filters: {
        contactIds: inList('contactId', z.array(z.string())),
        companyId: eq('companyId', z.string()),
        statuses: inList('status', z.array(statusEnum)),
        currency: eq('currency', z.string().length(3)),
        quoteId: eq('quoteId', z.string()),
        minTotal: gte('total', minor),
        maxTotal: lte('total', minor),
        dueFrom: gte('dueDate', iso),
        dueTo: lte('dueDate', iso),
        issuedFrom: gte('issuedAt', iso),
        issuedTo: lte('issuedAt', iso),
        hasBalance: derived(z.boolean().describe('true = issued with an unpaid balance'), (r, v) => {
          const inv = r as unknown as Invoice;
          return (inv.status === 'issued' && balanceOf(inv) > 0) === v;
        }),
        overdue: derived(z.boolean().describe('true = issued, balance > 0 and due date before now'), (r, v, ctx) => isOverdue(r as unknown as Invoice, nowMs(ctx)) === v),
      },
      defaultSort: (a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id),
    }),

    customAction({
      id: 'M28.A04', name: 'Add invoice line item',
      description: 'Append a line item to a draft invoice and recompute totals (the invoice keeps its effective tax rate). The product default price is used when no unit amount is given.',
      synonyms: ['add a line to the invoice', 'bill an extra item', 'add charge'],
      needs: ['M25.A03'],
      kind: 'patch', risk: 'write', entity: 'invoices',
      input: z.object({ id: z.string(), line: lineInput }),
      output: invOut,
      handler: (input, ctx) => {
        const inv = assertRef(ctx.store, 'invoices', input.id);
        assertDraft(inv, 'lines can be added');
        const lines = [...inv.lineItems, buildLine(ctx.store, input.line, inv.currency, inv.lineItems)];
        return ctx.store.c('invoices').update(inv.id, { lineItems: lines, ...compute(lines, inv.discountMinor, retax(inv, lines, inv.discountMinor)) }).after!;
      },
    }),

    customAction({
      id: 'M28.A05', name: 'Update draft invoice',
      description: 'Edit a draft invoice: replace its line items, change the discount or tax rate, or set the due date. Only drafts can be updated; issued, paid and void invoices are locked.',
      synonyms: ['edit invoice', 'change the invoice lines', 'revise draft', 'apply discount to invoice'],
      kind: 'patch', risk: 'write', entity: 'invoices',
      input: z.object({
        id: z.string(), lineItems: z.array(lineInput).max(100).optional().describe('replaces all lines'), discountMinor: minor.nonnegative().optional(),
        taxRatePercent: z.number().min(0).max(100).optional(), dueDate: iso.nullable().optional(),
      }),
      output: invOut,
      handler: (input, ctx) => {
        const inv = assertRef(ctx.store, 'invoices', input.id);
        assertDraft(inv, 'it can be updated');
        if (input.lineItems === undefined && input.discountMinor === undefined && input.taxRatePercent === undefined && input.dueDate === undefined) {
          throw new ActionError('VALIDATION', 'Provide at least one field to change');
        }
        const lines = input.lineItems ? buildLines(ctx.store, input.lineItems, inv.currency) : inv.lineItems;
        const discount = input.discountMinor ?? inv.discountMinor;
        const tax = input.taxRatePercent !== undefined ? taxFor(subtotalOf(lines), discount, input.taxRatePercent) : retax(inv, lines, discount);
        return ctx.store.c('invoices').update(inv.id, {
          lineItems: lines, ...compute(lines, discount, tax), ...(input.dueDate !== undefined ? { dueDate: input.dueDate } : {}),
        }).after!;
      },
    }),

    customAction({
      id: 'M28.A06', name: 'Set invoice due date',
      description: 'Change the due date of a draft or issued invoice. Paid and void invoices cannot change; a due date cannot be cleared once issued.',
      synonyms: ['extend payment deadline', 'move the due date', 'give more time to pay', 'change payment terms'],
      kind: 'patch', risk: 'write', entity: 'invoices',
      input: z.object({ id: z.string(), dueDate: iso.nullable() }),
      output: invOut,
      handler: (input, ctx) => {
        const inv = assertRef(ctx.store, 'invoices', input.id);
        if (inv.status !== 'draft' && inv.status !== 'issued') throw new ActionError('GUARD_FAILED', `Invoice ${inv.number} is ${inv.status}; its due date can no longer change`);
        if (input.dueDate === null && inv.status === 'issued') throw new ActionError('VALIDATION', 'An issued invoice needs a due date');
        if (input.dueDate !== null) {
          const t = Date.parse(input.dueDate);
          if (Number.isNaN(t)) throw new ActionError('VALIDATION', 'Invalid dueDate');
          if (inv.issuedAt && t < Date.parse(inv.issuedAt)) throw new ActionError('VALIDATION', 'Due date cannot be before the issue date');
        }
        return ctx.store.c('invoices').update(inv.id, { dueDate: input.dueDate }).after!;
      },
    }),

    customAction({
      id: 'M28.A07', name: 'Issue invoice',
      description: 'Issue a draft invoice to the customer for the first time: needs at least one line item. If no due date is set it defaults to net 30 from today. Visible to the customer, so it is external. Stamps issuedAt. Only for drafts: to remind a customer about an invoice already issued, use Send invoice reminder (M28.A08).',
      synonyms: ['send the draft invoice', 'finalise invoice', 'make invoice live', 'publish invoice to customer'],
      overlapGroup: 'send',
      useWhen: 'Turning a draft invoice into a real one. To nudge a customer about an unpaid invoice use Send invoice reminder.',
      needs: ['M28.A03'],
      kind: 'transition', risk: 'external', entity: 'invoices',
      input: z.object({ id: z.string(), dueDate: iso.optional().describe('defaults to the existing due date, else today + 30 days') }),
      output: invOut,
      handler: (input, ctx) => {
        const inv = assertRef(ctx.store, 'invoices', input.id);
        if (inv.status !== 'draft') throw new ActionError('INVALID_TRANSITION', `Invoice ${inv.number} is ${inv.status}; only a draft can be issued`, { from: inv.status, to: 'issued' });
        if (inv.lineItems.length === 0) throw new ActionError('GUARD_FAILED', `Invoice ${inv.number} has no line items`);
        const now = nowMs(ctx);
        const due = input.dueDate ?? inv.dueDate ?? new Date(now + DEFAULT_PAYMENT_TERM_DAYS * DAY_MS).toISOString();
        const dueMs = Date.parse(due);
        if (Number.isNaN(dueMs)) throw new ActionError('VALIDATION', 'Invalid dueDate');
        if (localDate(dueMs, ctx.clock.timeZone) < localDate(now, ctx.clock.timeZone)) throw new ActionError('VALIDATION', 'Due date cannot be before today');
        const contact = ctx.store.c('contacts').require(inv.contactId);
        const updated = ctx.store.c('invoices').update(inv.id, { status: 'issued', issuedAt: ctx.clock.now().toISOString(), dueDate: due }).after!;
        emitExternal(ctx, 'email', { type: 'invoice_issued', invoiceId: inv.id, to: contact.email });
        return updated;
      },
    }),

    customAction({
      id: 'M28.A08', name: 'Send invoice reminder',
      description: 'Email the customer a payment reminder for an issued invoice that still has a balance. Writes an outbound email (purpose invoice_reminder, linked to the invoice) with status sent plus an outbox item. Needs a contact email.',
      synonyms: ['chase payment', 'nudge for payment', 'dunning email', 'remind them to pay', 'payment reminder'],
      overlapGroup: 'send',
      useWhen: 'Following up on an unpaid issued invoice. For a plain email use Draft email; to issue a draft invoice use Issue invoice.',
      needs: ['M28.A10', 'M28.A03'],
      kind: 'custom', risk: 'external', entity: 'emailMessages', idempotent: true,
      input: z.object({ id: z.string().describe('invoices id'), note: z.string().max(1000).optional().describe('extra text appended to the reminder') }),
      output: ENTITIES.emailMessages.schema,
      handler: (input, ctx) => {
        const inv = assertRef(ctx.store, 'invoices', input.id);
        if (inv.status !== 'issued') throw new ActionError('GUARD_FAILED', `Invoice ${inv.number} is ${inv.status}; reminders are only for issued invoices`);
        const balance = balanceOf(inv);
        if (balance <= 0) throw new ActionError('GUARD_FAILED', `Invoice ${inv.number} has no outstanding balance`);
        const overdue = isOverdue(inv, nowMs(ctx));
        const dueText = inv.dueDate ? inv.dueDate.slice(0, 10) : 'on receipt';
        return sendSimulatedEmail(ctx, {
          contactId: inv.contactId, purpose: 'invoice_reminder', relatedEntity: { entity: 'invoices', id: inv.id },
          subject: overdue ? `Reminder: invoice ${inv.number} is overdue` : `Reminder: invoice ${inv.number} is due ${dueText}`,
          body: `Invoice ${inv.number} ${overdue ? 'was due on' : 'is due on'} ${dueText}. Outstanding balance: ${balance} ${inv.currency} (minor units). Please arrange payment.${input.note ? ` ${input.note}` : ''}`,
        });
      },
    }),

    customAction({
      id: 'M28.A09', name: 'Void unpaid invoice',
      description: 'Void a draft or issued invoice that has received no payment (amountPaid must be 0); paid invoices and invoices with any payment cannot be voided. Pending payment requests for the invoice are cancelled.',
      synonyms: ['cancel the invoice', 'write off invoice', 'annul invoice', 'invalidate bill'],
      overlapGroup: 'cancel',
      useWhen: 'The thing to cancel is an invoice with nothing paid. For partly paid invoices remove the payment allocations first.',
      kind: 'transition', risk: 'destructive', entity: 'invoices',
      input: z.object({ id: z.string() }),
      output: invOut,
      handler: (input, ctx) => {
        const inv = assertRef(ctx.store, 'invoices', input.id);
        if (inv.status === 'void') throw new ActionError('CONFLICT', `Invoice ${inv.number} is already void`);
        if (inv.status === 'paid') throw new ActionError('INVALID_TRANSITION', `Invoice ${inv.number} is paid and cannot be voided`, { from: 'paid', to: 'void' });
        if (inv.amountPaid > 0) throw new ActionError('GUARD_FAILED', `Invoice ${inv.number} has ${inv.amountPaid} paid against it; remove the payment allocations before voiding`, { amountPaid: inv.amountPaid });
        const voided = ctx.store.c('invoices').update(inv.id, { status: 'void', voidedAt: ctx.clock.now().toISOString() }).after!;
        for (const pr of ctx.store.c('paymentRequests').find((r) => r.invoiceId === inv.id && r.status === 'pending')) {
          ctx.store.c('paymentRequests').update(pr.id, { status: 'cancelled' });
        }
        return voided;
      },
    }),

    customAction({
      id: 'M28.A10', name: 'List overdue invoices',
      description: 'List issued invoices with an outstanding balance whose due date is before now. Each item is the invoice plus daysOverdue (whole calendar days in the business time zone), balanceMinor and paymentState (unpaid or partially_paid). minDaysOverdue is inclusive (>=). Sorted most overdue first.',
      synonyms: ['who owes us money', 'late payments', 'past due invoices', 'overdue receivables'],
      overlapGroup: 'search',
      useWhen: 'You need overdue invoices with days overdue and balance, e.g. to chase them. For general invoice filtering use Search invoices.',
      needs: ['M01.A03'],
      kind: 'search', risk: 'read', entity: 'invoices',
      input: z.object({
        minDaysOverdue: z.number().int().min(0).default(0).describe('inclusive: invoices overdue by at least this many days'),
        contactId: z.string().optional(),
        limit: z.number().int().min(1).max(200).default(25),
        offset: z.number().int().min(0).default(0),
      }),
      output: z.object({ items: z.array(ENTITIES.invoices.schema.extend({ daysOverdue: z.number(), balanceMinor: z.number(), paymentState: z.enum(['unpaid', 'partially_paid']) })), total: z.number() }),
      handler: (input, ctx) => {
        if (input.contactId) assertRef(ctx.store, 'contacts', input.contactId);
        const now = nowMs(ctx);
        const rows = ctx.store.c('invoices').all()
          .filter((inv) => isOverdue(inv, now) && (!input.contactId || inv.contactId === input.contactId))
          .map((inv) => ({ ...inv, daysOverdue: calendarDaysBetween(Date.parse(inv.dueDate!), now, ctx.clock.timeZone), balanceMinor: balanceOf(inv), paymentState: paymentState(inv) }))
          .filter((r) => r.daysOverdue >= input.minDaysOverdue)
          .sort((a, b) => b.daysOverdue - a.daysOverdue || a.id.localeCompare(b.id));
        return { items: rows.slice(input.offset, input.offset + input.limit), total: rows.length };
      },
    }),
  ],
});
