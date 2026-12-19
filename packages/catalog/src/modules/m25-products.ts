/**
 * M25 Products. Catalog: "Manage items offered for purchase."
 * SKUs are unique across products and variants (case-insensitive).
 * Inventory is only meaningful when trackInventory is true. For a product with variants, product.inventory is the sum of its variants.
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import type { HandlerContext } from '@askai/core';
import type { EntityTypes, Store } from '@askai/store';
import {
  defineModule, getAction, searchAction, createAction, patchAction, archiveAction, customAction, assertRef, derived, eq, contains,
} from '../factories/index.ts';

type Product = EntityTypes['products'];
type Variant = Product['variants'][number];
type Ctx = HandlerContext<Store>;

const sku = z.string().min(1).max(64).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'letters, digits, . _ -');
const qty = z.number().int().min(0).max(10_000_000);

/** Throws CONFLICT if any other product or variant already uses this SKU. */
function assertSkuFree(store: Store, wanted: string, self?: { productId: string; variantId?: string }): void {
  const s = wanted.toLowerCase();
  for (const p of store.c('products').all()) {
    if (p.sku?.toLowerCase() === s && !(self && self.productId === p.id && !self.variantId)) throw new ActionError('CONFLICT', `SKU ${wanted} is already used by product ${p.id}`, { productId: p.id });
    for (const v of p.variants) {
      if (v.sku.toLowerCase() === s && !(self && self.productId === p.id && self.variantId === v.id)) throw new ActionError('CONFLICT', `SKU ${wanted} is already used by variant ${v.id} of ${p.id}`, { productId: p.id, variantId: v.id });
    }
  }
}

function requireVariant(p: Product, variantId: string): Variant {
  const v = p.variants.find((x) => x.id === variantId);
  if (!v) throw new ActionError('NOT_FOUND', `Variant ${variantId} not found on product ${p.id}`, { variantId });
  return v;
}

function assertActive(p: Product): void {
  if (p.archived) throw new ActionError('GUARD_FAILED', `Product ${p.id} is archived`);
}

function nextVariantId(p: Product): string {
  let n = p.variants.length + 1;
  const ids = new Set(p.variants.map((v) => v.id));
  while (ids.has(`var_${n}`)) n += 1;
  return `var_${n}`;
}

const sumInventory = (vs: Variant[]): number => vs.reduce((s, v) => s + v.inventory, 0);

export default defineModule({
  id: 'M25',
  key: 'products',
  name: 'Products',
  description: 'Manage items offered for purchase.',
  entity: 'products',
  actions: [
    createAction({
      id: 'M25.A01', name: 'Create product',
      description: 'Add a product to the catalog with optional SKU, tax category, stock tracking and starting inventory. SKUs must be unique. Add prices separately with Create product price.',
      synonyms: ['add an item', 'new product', 'list a product for sale', 'add to catalog'],
      overlapGroup: 'create',
      useWhen: 'Defining something that can be sold. Prices are separate: use Create product price afterwards.',
      entity: 'products',
      input: z.object({
        name: z.string().min(1).max(200),
        description: z.string().max(4000).optional(),
        sku: sku.optional(),
        trackInventory: z.boolean().default(false),
        inventory: qty.default(0),
        taxCategory: z.string().max(60).optional(),
      }),
      validate: (input, ctx) => {
        if (input.sku) assertSkuFree(ctx.store, input.sku);
        if (!input.trackInventory && input.inventory > 0) throw new ActionError('VALIDATION', 'inventory needs trackInventory = true');
      },
      build: (input) => ({
        name: input.name, description: input.description ?? '', sku: input.sku ?? null, inventory: input.inventory, trackInventory: input.trackInventory,
        variants: [], taxCategory: input.taxCategory ?? null, defaultPriceId: null, archived: false,
      }),
    }),

    getAction({
      id: 'M25.A02', name: 'Get product details',
      description: 'Fetch one product by id with its variants, SKU, inventory, tax category and default price.',
      synonyms: ['show product', 'product info', 'open item'],
      overlapGroup: 'get',
      useWhen: 'You already know the product id.',
      entity: 'products',
    }),

    searchAction({
      id: 'M25.A03', name: 'Search products',
      description: 'Find products by name, description or SKU text, tax category, tracking, and stock level (inStock = available units or untracked).',
      synonyms: ['list products', 'find items', 'what do we sell', 'products low on stock'],
      overlapGroup: 'search',
      useWhen: 'Looking for catalog items. For their prices use List product prices.',
      entity: 'products',
      textFields: ['name', 'description', 'sku'],
      filters: {
        sku: contains('sku', z.string()),
        taxCategory: eq('taxCategory', z.string()),
        trackInventory: eq('trackInventory', z.boolean()),
        inStock: derived(z.boolean().describe('tracked products with inventory > 0, plus untracked products'), (r, v) => {
          const p = r as unknown as Product;
          return (!p.trackInventory || p.inventory > 0) === v;
        }),
        maxInventory: derived(z.number().int().describe('tracked products with inventory <= this (low stock)'), (r, v) => {
          const p = r as unknown as Product;
          return p.trackInventory && p.inventory <= v;
        }),
      },
      defaultSort: (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
    }),

    patchAction({
      id: 'M25.A04', name: 'Update product details',
      description: 'Change a product\'s name, description or tax category.',
      synonyms: ['edit product', 'rename product', 'change product description', 'set tax category'],
      entity: 'products',
      input: z.object({
        id: z.string(), name: z.string().min(1).max(200).optional(), description: z.string().max(4000).optional(), taxCategory: z.string().max(60).nullable().optional(),
      }),
      guard: (_p, i) => {
        if (i.name === undefined && i.description === undefined && i.taxCategory === undefined) throw new ActionError('VALIDATION', 'Provide at least one of name, description, taxCategory');
      },
      apply: (_p, i) => ({
        ...(i.name !== undefined ? { name: i.name } : {}), ...(i.description !== undefined ? { description: i.description } : {}),
        ...(i.taxCategory !== undefined ? { taxCategory: i.taxCategory } : {}),
      }),
    }),

    archiveAction({
      id: 'M25.A05', name: 'Archive product',
      description: 'Archive a product so it is hidden from the catalog and cannot be added to new quotes or invoices. Reversible only by a future unarchive.',
      synonyms: ['retire product', 'discontinue item', 'hide product', 'stop selling'],
      overlapGroup: 'archive',
      useWhen: 'The record is a product, not a price, contact, company, calendar or course.',
      entity: 'products',
    }),

    patchAction({
      id: 'M25.A06', name: 'Add product variant',
      description: 'Add a variant (size, colour, tier) with its own SKU and inventory. The product inventory becomes the sum of its variants.',
      synonyms: ['new size option', 'add a colour', 'create a variation'],
      kind: 'link',
      entity: 'products',
      input: z.object({ id: z.string(), name: z.string().min(1).max(120), sku, inventory: qty.default(0) }),
      guard: (p, i, ctx) => {
        assertActive(p);
        assertSkuFree(ctx.store, i.sku);
        if (p.variants.some((v) => v.name.toLowerCase() === i.name.toLowerCase())) throw new ActionError('CONFLICT', `Variant "${i.name}" already exists on ${p.id}`);
        if (!p.trackInventory && i.inventory > 0) throw new ActionError('VALIDATION', 'inventory needs trackInventory = true on the product');
      },
      apply: (p, i) => {
        const variants = [...p.variants, { id: nextVariantId(p), name: i.name, sku: i.sku, inventory: i.inventory }];
        return { variants, inventory: p.trackInventory ? sumInventory(variants) : p.inventory };
      },
    }),

    patchAction({
      id: 'M25.A07', name: 'Update product variant',
      description: 'Change a variant\'s name, SKU or inventory. Product inventory is re-summed from its variants.',
      synonyms: ['edit variant', 'rename size option', 'change variant stock'],
      entity: 'products',
      input: z.object({ id: z.string(), variantId: z.string(), name: z.string().min(1).max(120).optional(), sku: sku.optional(), inventory: qty.optional() }),
      guard: (p, i, ctx) => {
        assertActive(p);
        requireVariant(p, i.variantId);
        if (i.name === undefined && i.sku === undefined && i.inventory === undefined) throw new ActionError('VALIDATION', 'Provide at least one of name, sku, inventory');
        if (i.sku) assertSkuFree(ctx.store, i.sku, { productId: p.id, variantId: i.variantId });
        if (i.inventory !== undefined && !p.trackInventory) throw new ActionError('GUARD_FAILED', `Product ${p.id} does not track inventory`);
        if (i.name && p.variants.some((v) => v.id !== i.variantId && v.name.toLowerCase() === i.name!.toLowerCase())) throw new ActionError('CONFLICT', `Variant "${i.name}" already exists`);
      },
      apply: (p, i) => {
        const variants = p.variants.map((v) => (v.id === i.variantId ? {
          ...v, ...(i.name !== undefined ? { name: i.name } : {}), ...(i.sku !== undefined ? { sku: i.sku } : {}), ...(i.inventory !== undefined ? { inventory: i.inventory } : {}),
        } : v));
        return { variants, inventory: p.trackInventory ? sumInventory(variants) : p.inventory };
      },
    }),

    patchAction({
      id: 'M25.A08', name: 'Set product SKU',
      description: 'Set the SKU of a product, or of one of its variants when variantId is given. SKUs are unique across all products and variants.',
      synonyms: ['assign SKU', 'change the stock code', 'set item code'],
      entity: 'products',
      input: z.object({ id: z.string(), sku, variantId: z.string().optional() }),
      guard: (p, i, ctx) => {
        assertActive(p);
        if (i.variantId) requireVariant(p, i.variantId);
        assertSkuFree(ctx.store, i.sku, { productId: p.id, ...(i.variantId ? { variantId: i.variantId } : {}) });
      },
      apply: (p, i) => (i.variantId ? { variants: p.variants.map((v) => (v.id === i.variantId ? { ...v, sku: i.sku } : v)) } : { sku: i.sku }),
    }),

    patchAction({
      id: 'M25.A09', name: 'Set inventory quantity',
      description: 'Set the stock on hand for a product, or for one variant when variantId is given (the product total then follows). Only for products with inventory tracking on; a product with variants must be set per variant.',
      synonyms: ['update stock', 'adjust inventory', 'restock', 'set units on hand'],
      entity: 'products',
      input: z.object({ id: z.string(), quantity: qty, variantId: z.string().optional() }),
      guard: (p, i) => {
        assertActive(p);
        if (!p.trackInventory) throw new ActionError('GUARD_FAILED', `Product ${p.id} does not track inventory`);
        if (i.variantId) requireVariant(p, i.variantId);
        else if (p.variants.length > 0) throw new ActionError('GUARD_FAILED', `Product ${p.id} has variants; set inventory per variant (variantId)`);
      },
      apply: (p, i) => {
        if (!i.variantId) return { inventory: i.quantity };
        const variants = p.variants.map((v) => (v.id === i.variantId ? { ...v, inventory: i.quantity } : v));
        return { variants, inventory: sumInventory(variants) };
      },
    }),

    customAction({
      id: 'M25.A10', name: 'Get inventory availability',
      description: 'Report stock for a product (and each variant): units available, whether it is in stock, and optionally whether a requested quantity can be fulfilled. Untracked products are always available.',
      synonyms: ['is it in stock', 'how many are left', 'check stock', 'can we fulfil this many'],
      kind: 'get', risk: 'read', entity: 'products',
      input: z.object({ id: z.string(), variantId: z.string().optional(), quantity: z.number().int().positive().optional().describe('units wanted') }),
      output: z.object({
        productId: z.string(), name: z.string(), trackInventory: z.boolean(), available: z.number().nullable(), inStock: z.boolean(),
        requested: z.number().nullable(), canFulfil: z.boolean().nullable(),
        variants: z.array(z.object({ id: z.string(), name: z.string(), sku: z.string(), available: z.number().nullable(), inStock: z.boolean() })),
      }),
      handler: (input, ctx: Ctx) => {
        const p = assertRef(ctx.store, 'products', input.id);
        const only = input.variantId ? requireVariant(p, input.variantId) : undefined;
        const variants = p.variants.map((v) => ({ id: v.id, name: v.name, sku: v.sku, available: p.trackInventory ? v.inventory : null, inStock: !p.trackInventory || v.inventory > 0 }));
        const available = p.trackInventory ? (only ? only.inventory : p.inventory) : null;
        return {
          productId: p.id, name: p.name, trackInventory: p.trackInventory, available, inStock: available === null || available > 0,
          requested: input.quantity ?? null, canFulfil: input.quantity === undefined ? null : available === null || available >= input.quantity,
          variants: only ? variants.filter((v) => v.id === only.id) : variants,
        };
      },
    }),
  ],
});
