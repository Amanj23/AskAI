/**
 * M34 Tax Rules. Catalog: "Configure tax calculations for simulated sales."
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import {
  defineModule, getAction, searchAction, createAction, patchAction, customAction, assertRef,
  eq, contains,
} from '../factories/index.ts';
import { iso, calculateTax } from './_shared-d.ts';

const region = z.string().min(2).max(10).describe('country or country-state code, e.g. IN, GB, US-CA');
const rate = z.number().min(0).max(100);
const normRegion = (r: string): string => r.trim().toUpperCase();

export default defineModule({
  id: 'M34',
  key: 'tax_rules',
  name: 'Tax Rules',
  description: 'Configure tax calculations for simulated sales.',
  entity: 'taxRules',
  actions: [
    createAction({
      id: 'M34.A01', name: 'Create tax rule',
      description: 'Create an active tax rule: percentage rate for a region (country or country-state code), optionally for one product tax category, with tax-inclusive or exclusive pricing.',
      synonyms: ['add a tax rate', 'new VAT rule', 'set up GST', 'configure sales tax'],
      overlapGroup: 'create', useWhen: 'Defining a tax rate. For a customer exemption use Record customer tax exemption.',
      entity: 'taxRules',
      input: z.object({
        name: z.string().min(1).max(120), ratePercent: rate, region,
        productTaxCategory: z.string().max(60).nullable().optional().describe('null = applies to all categories'), inclusive: z.boolean().default(false),
      }),
      validate: (i, ctx) => {
        const cat = i.productTaxCategory ?? null;
        if (ctx.store.c('taxRules').count((r) => r.active && r.region.toUpperCase() === normRegion(i.region) && r.productTaxCategory === cat) > 0) {
          throw new ActionError('CONFLICT', `An active rule for ${normRegion(i.region)} / ${cat ?? 'all categories'} already exists`);
        }
      },
      build: (i) => ({ name: i.name, ratePercent: i.ratePercent, region: normRegion(i.region), productTaxCategory: i.productTaxCategory ?? null, inclusive: i.inclusive, active: true }),
    }),

    getAction({
      id: 'M34.A02', name: 'Get tax rule',
      description: 'Fetch one tax rule by id with its rate, region, category and inclusive flag.',
      synonyms: ['show tax rule', 'tax rate details', 'look up VAT rule'],
      overlapGroup: 'get', useWhen: 'The record is a tax rule.', needs: ['M34.A03'], entity: 'taxRules',
    }),

    searchAction({
      id: 'M34.A03', name: 'List tax rules',
      description: 'List tax rules, filtered by region, product tax category, inclusive flag or active state.',
      synonyms: ['show tax rates', 'which taxes apply in', 'active tax rules', 'search tax rules'],
      overlapGroup: 'search', useWhen: 'Browsing tax rules.', entity: 'taxRules',
      textFields: ['name', 'region'],
      filters: {
        region: contains('region', z.string()), productTaxCategory: eq('productTaxCategory', z.string()),
        inclusive: eq('inclusive', z.boolean()), active: eq('active', z.boolean()),
      },
      defaultSort: (a, b) => a.region.localeCompare(b.region) || a.name.localeCompare(b.name),
    }),

    patchAction({
      id: 'M34.A04', name: 'Set tax rate',
      description: 'Change the percentage rate (0-100) of an active tax rule. Affects future calculations only.',
      synonyms: ['change VAT percent', 'update tax percentage', 'new rate for'],
      entity: 'taxRules',
      input: z.object({ id: z.string(), ratePercent: rate }),
      guard: (r) => { if (!r.active) throw new ActionError('GUARD_FAILED', `Tax rule ${r.id} is deactivated`); },
      apply: (_r, i) => ({ ratePercent: i.ratePercent }),
    }),

    patchAction({
      id: 'M34.A05', name: 'Set applicable region',
      description: 'Change the region (country or country-state code) a tax rule applies to.',
      synonyms: ['apply rule to state', 'change tax jurisdiction', 'move rule to country'],
      entity: 'taxRules',
      input: z.object({ id: z.string(), region }),
      guard: (r, i, ctx) => {
        if (!r.active) throw new ActionError('GUARD_FAILED', `Tax rule ${r.id} is deactivated`);
        if (ctx.store.c('taxRules').count((x) => x.id !== r.id && x.active && x.region.toUpperCase() === normRegion(i.region) && x.productTaxCategory === r.productTaxCategory) > 0) {
          throw new ActionError('CONFLICT', `Another active rule already covers ${normRegion(i.region)} / ${r.productTaxCategory ?? 'all categories'}`);
        }
      },
      apply: (_r, i) => ({ region: normRegion(i.region) }),
    }),

    patchAction({
      id: 'M34.A06', name: 'Set product tax category',
      description: 'Limit a tax rule to one product tax category, or null for all categories.',
      synonyms: ['rule for essentials only', 'tax category for rule', 'apply to product class'],
      entity: 'taxRules',
      input: z.object({ id: z.string(), productTaxCategory: z.string().max(60).nullable() }),
      guard: (r, i, ctx) => {
        if (!r.active) throw new ActionError('GUARD_FAILED', `Tax rule ${r.id} is deactivated`);
        if (ctx.store.c('taxRules').count((x) => x.id !== r.id && x.active && x.region === r.region && x.productTaxCategory === i.productTaxCategory) > 0) {
          throw new ActionError('CONFLICT', `Another active rule already covers ${r.region} / ${i.productTaxCategory ?? 'all categories'}`);
        }
      },
      apply: (_r, i) => ({ productTaxCategory: i.productTaxCategory }),
    }),

    patchAction({
      id: 'M34.A07', name: 'Set tax-inclusive pricing',
      description: 'Choose whether prices already include this tax (inclusive: tax is carved out of the price) or tax is added on top (exclusive).',
      synonyms: ['prices include tax', 'tax exclusive pricing', 'switch to VAT-inclusive'],
      entity: 'taxRules',
      input: z.object({ id: z.string(), inclusive: z.boolean() }),
      guard: (r) => { if (!r.active) throw new ActionError('GUARD_FAILED', `Tax rule ${r.id} is deactivated`); },
      apply: (_r, i) => ({ inclusive: i.inclusive }),
    }),

    createAction({
      id: 'M34.A08', name: 'Record customer tax exemption',
      description: 'Record a tax exemption certificate for a contact. While it is unexpired (validUntil in the future or null), tax for that contact\'s orders is zero.',
      synonyms: ['customer is tax exempt', 'add exemption certificate', 'mark contact as non-taxable'],
      needs: ['M01.A03'], entity: 'taxExemptions',
      input: z.object({ contactId: z.string(), reason: z.string().min(1).max(300), certificateNumber: z.string().min(1).max(60), validUntil: iso.optional() }),
      refs: { contactId: 'contacts' },
      validate: (i, ctx) => {
        if (i.validUntil && Date.parse(i.validUntil) <= ctx.clock.now().getTime()) throw new ActionError('VALIDATION', 'validUntil must be in the future');
        if (ctx.store.c('taxExemptions').count((e) => e.certificateNumber === i.certificateNumber) > 0) throw new ActionError('CONFLICT', `Certificate ${i.certificateNumber} is already recorded`);
      },
      build: (i) => ({ contactId: i.contactId, reason: i.reason, certificateNumber: i.certificateNumber, validUntil: i.validUntil ?? null }),
    }),

    customAction({
      id: 'M34.A09', name: 'Calculate tax for order', kind: 'custom', risk: 'read',
      description: 'Compute tax for an order without changing it. Uses active rules for the order region (shipping address, or the region override) and each product tax category; category-specific rules beat generic ones, and exclusive rules add to the price while inclusive rules are carved out of it. Order discount is spread across lines. A contact with an unexpired exemption pays no tax. Returns a per-line breakdown.',
      synonyms: ['how much tax on order', 'tax breakdown', 'work out VAT for order', 'what tax applies'],
      needs: ['M32.A03'], entity: 'taxRules',
      input: z.object({ orderId: z.string(), region: region.optional().describe('override; default derived from the shipping address') }),
      output: z.object({
        orderId: z.string(), region: z.string().nullable(), currency: z.string(), exempt: z.boolean(),
        lines: z.array(z.object({
          lineItemId: z.string(), productId: z.string().nullable(), description: z.string(), taxCategory: z.string().nullable(),
          ruleId: z.string().nullable(), ruleName: z.string().nullable(), ratePercent: z.number(), inclusive: z.boolean(),
          taxableMinor: z.number(), taxMinor: z.number(), totalWithTaxMinor: z.number(),
        })),
        totalTaxMinor: z.number(), exclusiveTaxMinor: z.number(), inclusiveTaxMinor: z.number(),
      }),
      handler: (i, ctx) => {
        const o = assertRef(ctx.store, 'orders', i.orderId);
        return { orderId: o.id, ...calculateTax(ctx, o, i.region) };
      },
    }),

    patchAction({
      id: 'M34.A10', name: 'Deactivate tax rule',
      description: 'Switch a tax rule off so it no longer applies to calculations. Past orders keep their stored tax.',
      synonyms: ['disable tax rule', 'retire VAT rate', 'stop applying tax'],
      kind: 'transition', risk: 'destructive', entity: 'taxRules',
      input: z.object({ id: z.string() }),
      guard: (r) => { if (!r.active) throw new ActionError('CONFLICT', `Tax rule ${r.id} is already deactivated`); },
      apply: () => ({ active: false }),
    }),
  ],
});
