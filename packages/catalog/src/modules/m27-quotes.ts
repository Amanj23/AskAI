/**
 * M27 Quotes. Catalog: "Prepare proposed purchases for customer acceptance."
 * Totals: subtotal = sum(quantity x unit amount); total = subtotal - discount (quotes carry no tax; tax is added on the invoice).
 * Lifecycle: draft -> sent -> accepted -> converted (or declined / expired). Lines, discount are editable only while draft.
 * A sent quote is "expired" once expiresAt has passed, whatever its stored status.
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import type { HandlerContext } from '@askai/core';
import { ENTITIES } from '@askai/store';
import type { EntityTypes, Store } from '@askai/store';
import {
  defineModule, getAction, searchAction, createAction, customAction, assertRef, eq, inList, gte, lte, derived,
} from '../factories/index.ts';
import {
  iso, currencyCode, minor, lineInput, buildLine, buildLines, subtotalOf, checkDiscount, nextNumber, nowMs, sendSimulatedEmail, type LineItem,
} from './_shared-m21-30.ts';

type Quote = EntityTypes['quotes'];
type Ctx = HandlerContext<Store>;

const quoteOut = ENTITIES.quotes.schema;
const statusEnum = z.enum(['draft', 'sent', 'accepted', 'declined', 'expired', 'converted']);

const isExpired = (q: Quote, ctx: Ctx): boolean => q.status === 'expired' || (q.expiresAt !== null && Date.parse(q.expiresAt) <= nowMs(ctx));

function assertDraft(q: Quote, what: string): void {
  if (q.status !== 'draft') throw new ActionError('GUARD_FAILED', `Quote ${q.number} is ${q.status}; ${what} only while it is a draft`);
}

function totals(lines: LineItem[], discountMinor: number): { subtotal: number; discountMinor: number; total: number } {
  const subtotal = subtotalOf(lines);
  checkDiscount(discountMinor, subtotal);
  return { subtotal, discountMinor, total: subtotal - discountMinor };
}

function assertFutureOrNull(ctx: Ctx, at: string | null | undefined): void {
  if (at === null || at === undefined) return;
  const t = Date.parse(at);
  if (Number.isNaN(t)) throw new ActionError('VALIDATION', 'Invalid expiry date');
  if (t <= nowMs(ctx)) throw new ActionError('VALIDATION', 'Expiry must be in the future');
}

export default defineModule({
  id: 'M27',
  key: 'quotes',
  name: 'Quotes',
  description: 'Prepare proposed purchases for customer acceptance.',
  entity: 'quotes',
  stateMachine: {
    draft: ['sent'], sent: ['accepted', 'declined', 'expired'], accepted: ['converted'], declined: [], expired: ['sent'], converted: [],
  },
  actions: [
    createAction({
      id: 'M27.A01', name: 'Create quote',
      description: 'Create a draft quote for a contact with optional line items, discount and expiry. Line items give a description or product, quantity and unit amount in minor units; totals are computed.',
      synonyms: ['draft a proposal', 'prepare an estimate', 'new quotation', 'write up a quote'],
      overlapGroup: 'create',
      useWhen: 'Preparing a proposal before the customer agrees. To bill for agreed work use Create invoice.',
      needs: ['M01.A03', 'M25.A03'],
      entity: 'quotes',
      input: z.object({
        contactId: z.string().describe('contacts id'),
        currency: currencyCode.default('USD'),
        lineItems: z.array(lineInput).max(100).default([]),
        discountMinor: minor.nonnegative().default(0),
        expiresAt: iso.optional(),
      }),
      refs: { contactId: 'contacts' },
      validate: (input, ctx) => {
        assertFutureOrNull(ctx, input.expiresAt);
        const lines = buildLines(ctx.store, input.lineItems, input.currency);
        totals(lines, input.discountMinor);
      },
      build: (input, ctx) => {
        const contact = ctx.store.c('contacts').require(input.contactId);
        const lines = buildLines(ctx.store, input.lineItems, input.currency);
        return {
          number: nextNumber(ctx.store.c('quotes').all().map((q) => q.number), 'Q', 2000),
          contactId: contact.id, companyId: contact.companyId, status: 'draft' as const, lineItems: lines, ...totals(lines, input.discountMinor),
          currency: input.currency, expiresAt: input.expiresAt ?? null, sentAt: null, acceptedAt: null, invoiceId: null,
        };
      },
    }),

    getAction({
      id: 'M27.A02', name: 'Get quote details',
      description: 'Fetch one quote by id with its line items, totals, expiry and status.',
      synonyms: ['show quote', 'open proposal', 'quote info'],
      overlapGroup: 'get',
      useWhen: 'You already know the quote id.',
      entity: 'quotes',
    }),

    searchAction({
      id: 'M27.A03', name: 'Search quotes',
      description: 'Find quotes by number text, contact, company, status, currency, total range, expiry window, or expiringSoon / expired as of now.',
      synonyms: ['list quotes', 'open proposals', 'quotes waiting for acceptance', 'quotes about to expire'],
      overlapGroup: 'search',
      useWhen: 'Looking for proposals. For bills use Search invoices.',
      entity: 'quotes',
      textFields: ['number'],
      filters: {
        contactIds: inList('contactId', z.array(z.string())),
        companyId: eq('companyId', z.string()),
        statuses: inList('status', z.array(statusEnum)),
        currency: eq('currency', z.string().length(3)),
        minTotal: gte('total', minor),
        maxTotal: lte('total', minor),
        expiresFrom: gte('expiresAt', iso),
        expiresTo: lte('expiresAt', iso),
        pastExpiry: derived(z.boolean().describe('true = sent quotes whose expiry date has passed'), (r, v, ctx) => {
          const q = r as unknown as Quote;
          return (q.status === 'sent' && isExpired(q, ctx)) === v;
        }),
      },
      defaultSort: (a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id),
    }),

    customAction({
      id: 'M27.A04', name: 'Add quote line item',
      description: 'Append a line item to a draft quote (description or product, quantity, unit amount in minor units) and recompute totals. The product default price is used when no unit amount is given.',
      synonyms: ['add a line to the quote', 'include another item', 'add product to proposal'],
      needs: ['M25.A03'],
      kind: 'patch', risk: 'write', entity: 'quotes',
      input: z.object({ id: z.string(), line: lineInput }),
      output: quoteOut,
      handler: (input, ctx) => {
        const q = assertRef(ctx.store, 'quotes', input.id);
        assertDraft(q, 'lines can be added');
        const lines = [...q.lineItems, buildLine(ctx.store, input.line, q.currency, q.lineItems)];
        return ctx.store.c('quotes').update(q.id, { lineItems: lines, ...totals(lines, q.discountMinor) }).after!;
      },
    }),

    customAction({
      id: 'M27.A05', name: 'Update quote line item',
      description: 'Change the description, quantity or unit amount of one line of a draft quote and recompute totals. The discount must still fit under the new subtotal.',
      synonyms: ['edit a quote line', 'change quantity on quote', 'adjust line price'],
      kind: 'patch', risk: 'write', entity: 'quotes',
      input: z.object({
        id: z.string(), lineItemId: z.string(), description: z.string().min(1).max(300).optional(),
        quantity: z.number().int().positive().max(100000).optional(), unitAmountMinor: minor.nonnegative().optional(),
      }),
      output: quoteOut,
      handler: (input, ctx) => {
        const q = assertRef(ctx.store, 'quotes', input.id);
        assertDraft(q, 'lines can be edited');
        if (!q.lineItems.some((l) => l.id === input.lineItemId)) throw new ActionError('NOT_FOUND', `Line ${input.lineItemId} not found on quote ${q.number}`, { lineItemId: input.lineItemId });
        if (input.description === undefined && input.quantity === undefined && input.unitAmountMinor === undefined) throw new ActionError('VALIDATION', 'Provide description, quantity or unitAmountMinor');
        const lines = q.lineItems.map((l) => (l.id === input.lineItemId ? {
          ...l, ...(input.description !== undefined ? { description: input.description } : {}), ...(input.quantity !== undefined ? { quantity: input.quantity } : {}),
          ...(input.unitAmountMinor !== undefined ? { unitAmountMinor: input.unitAmountMinor } : {}),
        } : l));
        return ctx.store.c('quotes').update(q.id, { lineItems: lines, ...totals(lines, q.discountMinor) }).after!;
      },
    }),

    customAction({
      id: 'M27.A06', name: 'Set quote expiry',
      description: 'Set or clear the date a draft or sent quote stops being acceptable (must be in the future). Giving an expired quote a new future expiry reopens it as sent (or draft if never sent).',
      synonyms: ['extend the quote', 'valid until', 'change quote deadline', 'give them more time'],
      kind: 'patch', risk: 'write', entity: 'quotes',
      input: z.object({ id: z.string(), expiresAt: iso.nullable() }),
      output: quoteOut,
      handler: (input, ctx) => {
        const q = assertRef(ctx.store, 'quotes', input.id);
        if (!['draft', 'sent', 'expired'].includes(q.status)) throw new ActionError('GUARD_FAILED', `Quote ${q.number} is ${q.status}; its expiry can no longer change`);
        assertFutureOrNull(ctx, input.expiresAt);
        if (q.status === 'expired' && input.expiresAt === null) throw new ActionError('VALIDATION', 'Give an expired quote a new future expiry date');
        return ctx.store.c('quotes').update(q.id, { expiresAt: input.expiresAt, ...(q.status === 'expired' ? { status: q.sentAt ? ('sent' as const) : ('draft' as const) } : {}) }).after!;
      },
    }),

    customAction({
      id: 'M27.A07', name: 'Apply quote discount',
      description: 'Set the discount on a draft quote, either as a fixed amount in minor units or as a percent of the subtotal (replaces any existing discount; 0 removes it). Cannot exceed the subtotal.',
      synonyms: ['give a discount', 'take 10% off the quote', 'reduce the quote total', 'add a rebate'],
      kind: 'patch', risk: 'write', entity: 'quotes',
      input: z.object({
        id: z.string(), discountMinor: minor.nonnegative().optional(), discountPercent: z.number().min(0).max(100).optional(),
      }).refine((v) => (v.discountMinor === undefined) !== (v.discountPercent === undefined), 'Provide exactly one of discountMinor or discountPercent'),
      output: quoteOut,
      handler: (input, ctx) => {
        const q = assertRef(ctx.store, 'quotes', input.id);
        assertDraft(q, 'the discount can be changed');
        const subtotal = subtotalOf(q.lineItems);
        const discount = input.discountMinor ?? Math.round((subtotal * (input.discountPercent ?? 0)) / 100);
        return ctx.store.c('quotes').update(q.id, totals(q.lineItems, discount)).after!;
      },
    }),

    customAction({
      id: 'M27.A08', name: 'Send quote for acceptance',
      description: 'Email a draft quote to the customer and mark it sent. Needs at least one line item, an unexpired expiry date (if any) and a contact with an email address. Visible to the customer, so it is external.',
      synonyms: ['email the proposal', 'deliver the quote to the customer', 'issue the estimate', 'submit quote for approval'],
      overlapGroup: 'send',
      useWhen: 'Sending a quote to a customer. For invoices use Issue invoice; for plain emails use the email actions.',
      needs: ['M27.A03'],
      kind: 'transition', risk: 'external', entity: 'quotes', idempotent: true,
      input: z.object({ id: z.string() }),
      output: quoteOut,
      handler: (input, ctx) => {
        const q = assertRef(ctx.store, 'quotes', input.id);
        if (ctx.idempotencyKey !== undefined && ctx.store.idempotency.has(ctx.idempotencyKey)) return q; // retry of an already completed send
        if (q.status !== 'draft') throw new ActionError('INVALID_TRANSITION', `Quote ${q.number} is ${q.status}; only draft quotes can be sent`, { from: q.status, to: 'sent' });
        if (q.lineItems.length === 0) throw new ActionError('GUARD_FAILED', `Quote ${q.number} has no line items`);
        if (isExpired(q, ctx)) throw new ActionError('GUARD_FAILED', `Quote ${q.number} expired on ${q.expiresAt}; set a new expiry first`);
        sendSimulatedEmail(ctx, {
          contactId: q.contactId, purpose: 'general', relatedEntity: { entity: 'quotes', id: q.id },
          subject: `Your quote ${q.number}`, body: `Quote ${q.number} for ${q.total} ${q.currency} (minor units) is ready for your review.${q.expiresAt ? ` It is valid until ${q.expiresAt.slice(0, 10)}.` : ''}`,
        });
        return ctx.store.c('quotes').update(q.id, { status: 'sent', sentAt: ctx.clock.now().toISOString() }).after!;
      },
    }),

    customAction({
      id: 'M27.A09', name: 'Record quote acceptance',
      description: 'Record that the customer accepted a quote. Only a sent quote that has not expired can be accepted; stamps acceptedAt.',
      synonyms: ['customer said yes', 'mark quote accepted', 'quote approved', 'they signed off'],
      kind: 'transition', risk: 'write', entity: 'quotes',
      input: z.object({ id: z.string() }),
      output: quoteOut,
      handler: (input, ctx) => {
        const q = assertRef(ctx.store, 'quotes', input.id);
        if (q.status === 'expired') throw new ActionError('GUARD_FAILED', `Quote ${q.number} has expired and can no longer be accepted`);
        if (q.status !== 'sent') throw new ActionError('INVALID_TRANSITION', `Quote ${q.number} is ${q.status}; only a sent quote can be accepted`, { from: q.status, to: 'accepted' });
        if (isExpired(q, ctx)) throw new ActionError('GUARD_FAILED', `Quote ${q.number} expired on ${q.expiresAt}`);
        return ctx.store.c('quotes').update(q.id, { status: 'accepted', acceptedAt: ctx.clock.now().toISOString() }).after!;
      },
    }),

    customAction({
      id: 'M27.A10', name: 'Convert accepted quote to invoice',
      description: 'Create a draft invoice from an accepted quote with the same line items, discount and currency, linked through quoteId, and mark the quote converted. The invoice still has to be issued. If the customer has only just said yes, record that first with Record quote acceptance (on a quote already accepted it changes nothing).',
      synonyms: ['turn the quote into an invoice', 'bill the accepted proposal', 'invoice from quote'],
      needs: ['M27.A03'],
      kind: 'transition', risk: 'write', entity: 'quotes', idempotent: true,
      input: z.object({ id: z.string() }),
      output: ENTITIES.invoices.schema,
      handler: (input, ctx) => {
        const q = assertRef(ctx.store, 'quotes', input.id);
        const key = ctx.idempotencyKey;
        if (key !== undefined) {
          const existing = ctx.store.idempotency.get(key);
          const inv = existing === undefined ? undefined : ctx.store.c('invoices').get(existing);
          if (inv) return inv;
        }
        if (q.status === 'converted') throw new ActionError('CONFLICT', `Quote ${q.number} is already converted to invoice ${q.invoiceId}`, { invoiceId: q.invoiceId });
        if (q.status !== 'accepted') throw new ActionError('INVALID_TRANSITION', `Quote ${q.number} is ${q.status}; only an accepted quote can be converted`, { from: q.status, to: 'converted' });
        const invoice = ctx.store.c('invoices').insert({
          number: nextNumber(ctx.store.c('invoices').all().map((i) => i.number), 'INV', 1001),
          contactId: q.contactId, companyId: q.companyId, status: 'draft', lineItems: q.lineItems.map((l) => ({ ...l })),
          subtotal: q.subtotal, discountMinor: q.discountMinor, taxMinor: 0, total: q.total, amountPaid: 0, currency: q.currency,
          dueDate: null, issuedAt: null, paidAt: null, voidedAt: null, quoteId: q.id,
        });
        ctx.store.c('quotes').update(q.id, { status: 'converted', invoiceId: invoice.id });
        if (ctx.idempotencyKey !== undefined) ctx.store.idempotency.set(ctx.idempotencyKey, invoice.id);
        return invoice;
      },
    }),
  ],
});
