/**
 * M30 Subscriptions. Catalog: "Manage recurring customer billing agreements."
 * States: trialing | active | paused | past_due | cancelled (terminal).
 *  - create: recurring, unarchived price only; starts trialing when the price has a trial, else active; one live subscription per contact and price
 *  - change plan: active or trialing only, to a recurring price with the same billing interval and currency (no proration is modelled)
 *  - quantity: any non-cancelled subscription; trial end: trialing only; pause: active only; resume: paused only; cancel: any non-cancelled
 *  - next invoice amount = price amount x quantity, billed at the end of the trial (trialing) or the end of the current period
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import type { HandlerContext } from '@askai/core';
import type { EntityTypes, Store } from '@askai/store';
import {
  defineModule, getAction, searchAction, createAction, patchAction, transitionAction, customAction, assertRef, inList, gte, lte, derived,
} from '../factories/index.ts';
import { iso, addInterval, nowMs, DAY_MS } from './_shared-m21-30.ts';

type Sub = EntityTypes['subscriptions'];
type Price = EntityTypes['prices'];
type Ctx = HandlerContext<Store>;

const statusEnum = z.enum(['trialing', 'active', 'paused', 'past_due', 'cancelled']);
const LIVE: Sub['status'][] = ['trialing', 'active', 'paused', 'past_due'];

function assertRecurringUsable(ctx: Ctx, price: Price): void {
  if (price.archived) throw new ActionError('GUARD_FAILED', `Price ${price.id} is archived`);
  if (price.interval === 'one_time') throw new ActionError('GUARD_FAILED', `Price ${price.id} is one-time; subscriptions need a recurring price`);
  const product = ctx.store.c('products').get(price.productId);
  if (product?.archived) throw new ActionError('GUARD_FAILED', `Product ${product.name} is archived`);
}

export default defineModule({
  id: 'M30',
  key: 'subscriptions',
  name: 'Subscriptions',
  description: 'Manage recurring customer billing agreements.',
  entity: 'subscriptions',
  stateMachine: {
    trialing: ['active', 'paused', 'cancelled'], active: ['paused', 'past_due', 'cancelled'], paused: ['active', 'cancelled'],
    past_due: ['active', 'cancelled'], cancelled: [],
  },
  actions: [
    createAction({
      id: 'M30.A01', name: 'Create subscription',
      description: 'Start a recurring subscription for a contact on a recurring price. Begins trialing for the length of the price trial (if any), otherwise active, with the first period starting now. A contact cannot hold two live subscriptions on the same price.',
      synonyms: ['sign them up for a plan', 'start billing monthly', 'subscribe a customer', 'add a recurring plan'],
      overlapGroup: 'create',
      useWhen: 'Starting recurring billing. For one-off charges use Create invoice.',
      needs: ['M01.A03', 'M26.A03'],
      entity: 'subscriptions',
      input: z.object({ contactId: z.string(), priceId: z.string(), quantity: z.number().int().positive().max(100000).default(1) }),
      refs: { contactId: 'contacts', priceId: 'prices' },
      validate: (input, ctx) => {
        assertRecurringUsable(ctx, ctx.store.c('prices').require(input.priceId));
        if (ctx.store.c('contacts').require(input.contactId).archived) throw new ActionError('GUARD_FAILED', `Contact ${input.contactId} is archived`);
        const dup = ctx.store.c('subscriptions').find((s) => s.contactId === input.contactId && s.priceId === input.priceId && LIVE.includes(s.status))[0];
        if (dup) throw new ActionError('CONFLICT', `Contact already has subscription ${dup.id} (${dup.status}) on this price`, { subscriptionId: dup.id });
      },
      build: (input, ctx) => {
        const price = ctx.store.c('prices').require(input.priceId);
        const now = nowMs(ctx);
        const trialEnd = price.trialDays ? now + price.trialDays * DAY_MS : null;
        const periodEnd = trialEnd ?? addInterval(now, price.interval);
        return {
          contactId: input.contactId, priceId: price.id, quantity: input.quantity, status: trialEnd ? ('trialing' as const) : ('active' as const),
          trialEnd: trialEnd ? new Date(trialEnd).toISOString() : null, currentPeriodStart: new Date(now).toISOString(),
          currentPeriodEnd: new Date(periodEnd).toISOString(), cancelledAt: null,
        };
      },
    }),

    getAction({
      id: 'M30.A02', name: 'Get subscription details',
      description: 'Fetch one subscription by id with its price, quantity, status, trial end and current billing period.',
      synonyms: ['show subscription', 'plan details for customer', 'open subscription'],
      overlapGroup: 'get',
      useWhen: 'You already know the subscription id.',
      entity: 'subscriptions',
    }),

    searchAction({
      id: 'M30.A03', name: 'Search subscriptions',
      description: 'Find subscriptions by contact, status, price or product, renewal window (current period end) and trial end window.',
      synonyms: ['list subscriptions', 'who is subscribed', 'renewing soon', 'trials ending', 'past due subscribers'],
      overlapGroup: 'search',
      useWhen: 'Looking for recurring plans. For one-off bills use Search invoices.',
      entity: 'subscriptions',
      textFields: [],
      filters: {
        contactIds: inList('contactId', z.array(z.string())),
        statuses: inList('status', z.array(statusEnum)),
        priceIds: inList('priceId', z.array(z.string())),
        productId: derived(z.string(), (r, v, ctx) => ctx.store.c('prices').get(r.priceId as string)?.productId === v),
        renewsFrom: gte('currentPeriodEnd', iso),
        renewsTo: lte('currentPeriodEnd', iso),
        trialEndsFrom: gte('trialEnd', iso),
        trialEndsTo: lte('trialEnd', iso),
        live: derived(z.boolean().describe('true = not cancelled'), (r, v) => (r.status !== 'cancelled') === v),
      },
      defaultSort: (a, b) => a.currentPeriodEnd.localeCompare(b.currentPeriodEnd) || a.id.localeCompare(b.id),
    }),

    patchAction({
      id: 'M30.A04', name: 'Change subscription plan',
      description: 'Move an active or trialing subscription to another recurring price with the same billing interval and currency. No proration is applied; the current period is kept.',
      synonyms: ['upgrade the plan', 'downgrade subscription', 'switch tier', 'move to a different price'],
      needs: ['M30.A03', 'M26.A03'],
      entity: 'subscriptions',
      input: z.object({ id: z.string(), priceId: z.string().describe('prices id of the new plan') }),
      refs: { priceId: 'prices' },
      guard: (s, i, ctx) => {
        if (s.status !== 'active' && s.status !== 'trialing') throw new ActionError('GUARD_FAILED', `Subscription ${s.id} is ${s.status}; only active or trialing subscriptions can change plan`);
        if (s.priceId === i.priceId) throw new ActionError('CONFLICT', `Subscription ${s.id} is already on price ${i.priceId}`);
        const next = ctx.store.c('prices').require(i.priceId);
        const cur = ctx.store.c('prices').require(s.priceId);
        assertRecurringUsable(ctx, next);
        if (next.interval !== cur.interval) throw new ActionError('GUARD_FAILED', `New price bills ${next.interval} but the subscription bills ${cur.interval}; cancel and create a new subscription instead`);
        if (next.currency !== cur.currency) throw new ActionError('GUARD_FAILED', `New price is in ${next.currency}, the subscription is in ${cur.currency}`);
      },
      apply: (_s, i) => ({ priceId: i.priceId }),
    }),

    patchAction({
      id: 'M30.A05', name: 'Update subscription quantity',
      description: 'Change the number of units (seats) on a subscription that is not cancelled. Takes effect from the next invoice.',
      synonyms: ['add seats', 'change number of licences', 'more units', 'reduce seats'],
      entity: 'subscriptions',
      input: z.object({ id: z.string(), quantity: z.number().int().positive().max(100000) }),
      guard: (s, i) => {
        if (s.status === 'cancelled') throw new ActionError('GUARD_FAILED', `Subscription ${s.id} is cancelled`);
        if (s.quantity === i.quantity) throw new ActionError('CONFLICT', `Subscription ${s.id} already has quantity ${i.quantity}`);
      },
      apply: (_s, i) => ({ quantity: i.quantity }),
    }),

    patchAction({
      id: 'M30.A06', name: 'Set subscription trial end',
      description: 'Shorten or extend the trial of a trialing subscription to a future date; billing starts when the trial ends. Only trialing subscriptions have a trial.',
      synonyms: ['extend the free trial', 'end trial on', 'give more trial time', 'change trial length'],
      entity: 'subscriptions',
      input: z.object({ id: z.string(), trialEnd: iso }),
      guard: (s, i, ctx) => {
        if (s.status !== 'trialing') throw new ActionError('GUARD_FAILED', `Subscription ${s.id} is ${s.status}; only trialing subscriptions have a trial to change`);
        const t = Date.parse(i.trialEnd);
        if (Number.isNaN(t)) throw new ActionError('VALIDATION', 'Invalid trialEnd');
        if (t <= nowMs(ctx)) throw new ActionError('VALIDATION', 'trialEnd must be in the future');
      },
      apply: (s, i) => ({ trialEnd: i.trialEnd, currentPeriodEnd: Date.parse(i.trialEnd) > Date.parse(s.currentPeriodEnd) ? i.trialEnd : s.currentPeriodEnd }),
    }),

    transitionAction({
      id: 'M30.A07', name: 'Pause subscription',
      description: 'Pause billing on an active subscription. Trialing, past due, paused and cancelled subscriptions cannot be paused.',
      synonyms: ['put the subscription on hold', 'suspend billing', 'freeze the plan'],
      entity: 'subscriptions', to: 'paused', from: ['active'],
    }),

    transitionAction({
      id: 'M30.A08', name: 'Resume subscription',
      description: 'Resume a paused subscription and start a fresh billing period from now.',
      synonyms: ['restart billing', 'unpause the plan', 'reactivate paused subscription'],
      entity: 'subscriptions', to: 'active', from: ['paused'],
      extra: (s, _i, ctx) => {
        const price = ctx.store.c('prices').require(s.priceId);
        const now = nowMs(ctx);
        return { currentPeriodStart: new Date(now).toISOString(), currentPeriodEnd: new Date(addInterval(now, price.interval)).toISOString() };
      },
    }),

    transitionAction({
      id: 'M30.A09', name: 'Cancel subscription',
      description: 'Cancel a subscription immediately (trialing, active, paused or past due). Cancelled is final: stamps cancelledAt and stops all future invoices.',
      synonyms: ['end the subscription', 'stop recurring billing', 'terminate the plan', 'customer churned'],
      overlapGroup: 'cancel',
      useWhen: 'The thing to cancel is a recurring subscription, not an appointment, task, invoice or payment request.',
      entity: 'subscriptions', to: 'cancelled', from: ['trialing', 'active', 'paused', 'past_due'], risk: 'destructive',
      extra: (_s, _i, ctx) => ({ cancelledAt: ctx.clock.now().toISOString() }),
    }),

    customAction({
      id: 'M30.A10', name: 'Preview next subscription invoice',
      description: 'Preview the next charge for a subscription without creating anything: amount = price amount x quantity, the date it will be billed (trial end while trialing, else end of the current period) and the period it covers. Paused and cancelled subscriptions will not invoice (amount 0).',
      synonyms: ['what will they be charged next', 'upcoming invoice amount', 'next bill for this plan', 'renewal preview'],
      kind: 'custom', risk: 'read', entity: 'subscriptions',
      input: z.object({ id: z.string() }),
      output: z.object({
        subscriptionId: z.string(), willInvoice: z.boolean(), reason: z.string().nullable(), amountMinor: z.number(), currency: z.string(),
        unitAmountMinor: z.number(), quantity: z.number(), billingDate: z.string().nullable(), periodStart: z.string().nullable(), periodEnd: z.string().nullable(),
        description: z.string(),
      }),
      handler: (input, ctx) => {
        const s = assertRef(ctx.store, 'subscriptions', input.id);
        const price = assertRef(ctx.store, 'prices', s.priceId);
        const product = ctx.store.c('products').get(price.productId);
        const label = `${product?.name ?? price.productId} - ${price.label} x ${s.quantity}`;
        const base = { subscriptionId: s.id, currency: price.currency, unitAmountMinor: price.amountMinor, quantity: s.quantity, description: label };
        if (s.status === 'paused' || s.status === 'cancelled') {
          return { ...base, willInvoice: false, reason: `Subscription is ${s.status}`, amountMinor: 0, billingDate: null, periodStart: null, periodEnd: null };
        }
        const billingDate = s.status === 'trialing' && s.trialEnd ? s.trialEnd : s.currentPeriodEnd;
        const periodStart = billingDate;
        const periodEnd = new Date(addInterval(Date.parse(billingDate), price.interval)).toISOString();
        return {
          ...base, willInvoice: true, reason: s.status === 'past_due' ? 'Subscription is past due; the amount will be billed with any unpaid balance' : null,
          amountMinor: price.amountMinor * s.quantity, billingDate, periodStart, periodEnd,
        };
      },
    }),
  ],
});
