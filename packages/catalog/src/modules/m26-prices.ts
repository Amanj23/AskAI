/**
 * M26 Prices. Catalog: "Define product prices and billing intervals."
 * Amounts are integer minor units. Archived prices are frozen. Trials only make sense for recurring prices.
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import { ENTITIES } from '@askai/store';
import {
  defineModule, getAction, searchAction, createAction, patchAction, customAction, assertRef, eq, inList, derived,
} from '../factories/index.ts';
import { currencyCode, minor } from './_shared-m21-30.ts';

const interval = z.enum(['one_time', 'day', 'week', 'month', 'year']);

function assertEditable(p: { id: string; archived: boolean }): void {
  if (p.archived) throw new ActionError('GUARD_FAILED', `Price ${p.id} is archived and cannot be changed`);
}

export default defineModule({
  id: 'M26',
  key: 'prices',
  name: 'Prices',
  description: 'Define product prices and billing intervals.',
  entity: 'prices',
  actions: [
    createAction({
      id: 'M26.A01', name: 'Create product price',
      description: 'Add a price to a product: amount in minor units, currency, billing interval (one_time or recurring) and an optional trial for recurring prices. Use Set default product price to make it the product default.',
      synonyms: ['add a price', 'set pricing for product', 'new plan price', 'create a pricing tier'],
      overlapGroup: 'create',
      useWhen: 'Defining what a product costs. For the product itself use Create product.',
      needs: ['M25.A03'],
      entity: 'prices',
      input: z.object({
        productId: z.string().describe('products id'),
        label: z.string().min(1).max(120),
        amountMinor: minor.nonnegative(),
        currency: currencyCode,
        interval: interval.default('one_time'),
        trialDays: z.number().int().min(0).max(365).optional(),
      }),
      refs: { productId: 'products' },
      validate: (input, ctx) => {
        const p = ctx.store.c('products').require(input.productId);
        if (p.archived) throw new ActionError('GUARD_FAILED', `Product ${p.name} is archived`);
        if (input.trialDays && input.interval === 'one_time') throw new ActionError('VALIDATION', 'A one-time price cannot have a trial period');
      },
      build: (input) => ({
        productId: input.productId, label: input.label, amountMinor: input.amountMinor, currency: input.currency, interval: input.interval,
        trialDays: input.trialDays ?? null, archived: false,
      }),
    }),

    getAction({
      id: 'M26.A02', name: 'Get price details',
      description: 'Fetch one price by id with its amount, currency, interval and trial.',
      synonyms: ['show price', 'price info', 'how much is this plan'],
      overlapGroup: 'get',
      useWhen: 'You already know the price id.',
      entity: 'prices',
    }),

    searchAction({
      id: 'M26.A03', name: 'List product prices',
      description: 'List prices filtered by product, currency, billing interval, recurring or one-time, and archived state (hidden unless includeArchived).',
      synonyms: ['show prices for product', 'pricing list', 'all plans', 'monthly prices'],
      overlapGroup: 'search',
      useWhen: 'Looking up what products cost. For the products themselves use Search products.',
      needs: ['M25.A03'],
      entity: 'prices',
      textFields: ['label'],
      filters: {
        productIds: inList('productId', z.array(z.string())),
        currency: eq('currency', z.string().length(3)),
        intervals: inList('interval', z.array(interval)),
        recurring: derived(z.boolean().describe('true = billed on an interval, false = one-time'), (r, v) => (r.interval !== 'one_time') === v),
      },
      defaultSort: (a, b) => a.productId.localeCompare(b.productId) || a.amountMinor - b.amountMinor || a.id.localeCompare(b.id),
    }),

    patchAction({
      id: 'M26.A04', name: 'Update price label',
      description: 'Rename a price (the label customers and invoices show).',
      synonyms: ['rename price', 'change plan name', 'edit price label'],
      entity: 'prices',
      input: z.object({ id: z.string(), label: z.string().min(1).max(120) }),
      guard: assertEditable,
      apply: (_p, i) => ({ label: i.label }),
    }),

    patchAction({
      id: 'M26.A05', name: 'Set price amount',
      description: 'Change the amount (minor units, e.g. cents or paise). Applies to future quotes, invoices and subscription renewals that use this price; documents already created keep their own amounts.',
      synonyms: ['change the price', 'update cost', 'raise the price', 'reprice'],
      entity: 'prices',
      input: z.object({ id: z.string(), amountMinor: minor.nonnegative() }),
      guard: assertEditable,
      apply: (_p, i) => ({ amountMinor: i.amountMinor }),
    }),

    patchAction({
      id: 'M26.A06', name: 'Set price currency',
      description: 'Change the currency of a price without converting the amount (the amount keeps its minor-unit value).',
      synonyms: ['switch currency', 'price in dollars', 'change to INR'],
      entity: 'prices',
      input: z.object({ id: z.string(), currency: currencyCode }),
      guard: assertEditable,
      apply: (_p, i) => ({ currency: i.currency }),
    }),

    patchAction({
      id: 'M26.A07', name: 'Set billing interval',
      description: 'Change how often the price bills: one_time, day, week, month or year. Switching to one_time clears any trial.',
      synonyms: ['make it monthly', 'bill annually', 'switch to one-time', 'change billing frequency'],
      entity: 'prices',
      input: z.object({ id: z.string(), interval }),
      guard: assertEditable,
      apply: (_p, i) => ({ interval: i.interval, ...(i.interval === 'one_time' ? { trialDays: null } : {}) }),
    }),

    patchAction({
      id: 'M26.A08', name: 'Set trial period',
      description: 'Set the free-trial length in days for a recurring price (0 or null removes the trial). One-time prices cannot have a trial.',
      synonyms: ['add a free trial', 'set trial days', 'remove the trial', '14 day trial'],
      entity: 'prices',
      input: z.object({ id: z.string(), trialDays: z.number().int().min(0).max(365).nullable() }),
      guard: (p, i) => {
        assertEditable(p);
        if (i.trialDays && p.interval === 'one_time') throw new ActionError('GUARD_FAILED', `Price ${p.id} is one-time; set a recurring interval before adding a trial`);
      },
      apply: (_p, i) => ({ trialDays: i.trialDays === 0 ? null : i.trialDays }),
    }),

    customAction({
      id: 'M26.A09', name: 'Set default product price',
      description: 'Make a price the default for its product (used when a quote or invoice line names only the product). The price must be unarchived.',
      synonyms: ['make this the main price', 'primary price for product', 'default pricing'],
      kind: 'link', risk: 'write', entity: 'products',
      input: z.object({ id: z.string().describe('prices id to make the default') }),
      output: ENTITIES.products.schema,
      handler: (input, ctx) => {
        const price = assertRef(ctx.store, 'prices', input.id);
        assertEditable(price);
        const product = assertRef(ctx.store, 'products', price.productId);
        if (product.archived) throw new ActionError('GUARD_FAILED', `Product ${product.name} is archived`);
        if (product.defaultPriceId === price.id) throw new ActionError('CONFLICT', `Price ${price.id} is already the default`);
        return ctx.store.c('products').update(product.id, { defaultPriceId: price.id }).after!;
      },
    }),

    patchAction({
      id: 'M26.A10', name: 'Archive price',
      description: 'Archive a price so it can no longer be used for new items. Existing subscriptions on it keep running. A product\'s default price cannot be archived; set another default first.',
      synonyms: ['retire price', 'discontinue plan price', 'hide price'],
      overlapGroup: 'archive',
      useWhen: 'The record is a price, not a product.',
      risk: 'destructive',
      entity: 'prices',
      input: z.object({ id: z.string() }),
      guard: (p, _i, ctx) => {
        const product = ctx.store.c('products').get(p.productId);
        if (product?.defaultPriceId === p.id) throw new ActionError('GUARD_FAILED', `Price ${p.id} is the default price of ${product.name}; set another default first`);
      },
      apply: () => ({ archived: true }),
    }),
  ],
});
