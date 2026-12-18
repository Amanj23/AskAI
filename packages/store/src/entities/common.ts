import { z } from 'zod';

/** ISO-8601 instant, e.g. 2026-12-17T04:30:00.000Z (offsets allowed). */
export const iso = z.iso.datetime({ offset: true });
/** Calendar date, YYYY-MM-DD. */
export const isoDate = z.iso.date();
/** Integer minor units (cents / paise). */
export const money = z.number().int();
export const currency = z.string().length(3);
export const rid = z.string().min(1);
export const ridOrNull = rid.nullable();
export const isoOrNull = iso.nullable();

export const baseShape = {
  id: rid,
  createdAt: iso,
  updatedAt: iso,
};

export const entityRef = z.object({ entity: z.string(), id: z.string() });
export const entityRefOrNull = entityRef.nullable();

export const filterCond = z.object({
  field: z.string(),
  op: z.enum(['eq', 'neq', 'in', 'nin', 'gt', 'gte', 'lt', 'lte', 'contains', 'exists']),
  value: z.unknown().optional(),
});

export const address = z.object({
  line1: z.string(),
  city: z.string(),
  state: z.string(),
  postalCode: z.string(),
  country: z.string(),
});

export const lineItem = z.object({
  id: z.string(),
  productId: ridOrNull,
  description: z.string(),
  quantity: z.number().int().positive(),
  unitAmountMinor: money,
});

export const seoMeta = z.object({
  title: z.string(),
  description: z.string(),
  keywords: z.array(z.string()),
});
