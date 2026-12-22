/**
 * Private helpers shared by modules M21..M30 (scheduling, commerce, billing).
 * Pure functions plus a few store-reading helpers; nothing here calls the real clock.
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import type { Clock, HandlerContext } from '@askai/core';
import type { EntityTypes, Store } from '@askai/store';
import { emitExternal } from '../factories/index.ts';
import { assertCanEmail } from './_shared-b.ts';

type Ctx = HandlerContext<Store>;
export type LineItem = EntityTypes['invoices']['lineItems'][number];

export const MIN_MS = 60_000;
export const DAY_MS = 86_400_000;
/** Default payment term when an invoice is issued without a due date (net 30). Disclosed assumption. */
export const DEFAULT_PAYMENT_TERM_DAYS = 30;
export const BUSINESS_EMAIL = 'hello@acme-demo.test';

export const iso = z.string().describe('ISO-8601 date-time');
export const currencyCode = z.string().length(3).transform((s) => s.toUpperCase()).describe('ISO-4217 code, e.g. USD or INR');
export const minor = z.number().int().describe('integer minor units (cents / paise)');

/* ------------------------------------------------------------------ */
/* Time zones                                                          */
/* ------------------------------------------------------------------ */

/** Offset of a zone from UTC at an instant, in minutes. */
export function zoneOffsetMinutes(atMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(atMs));
  const get = (t: string): number => Number(parts.find((p) => p.type === t)?.value);
  return Math.round((Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - Math.floor(atMs / 1000) * 1000) / 60000);
}

/** Local calendar date (YYYY-MM-DD) of an instant in a zone. */
export function localDate(atMs: number, timeZone: string): string {
  return new Date(atMs + zoneOffsetMinutes(atMs, timeZone) * MIN_MS).toISOString().slice(0, 10);
}

/** Instant (ms) of a local date + HH:MM wall time in a zone. */
export function zonedInstant(date: string, hhmm: string, timeZone: string): number {
  const [y, mo, d] = date.split('-').map(Number) as [number, number, number];
  const [h, mi] = hhmm.split(':').map(Number) as [number, number];
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  let result = guess - zoneOffsetMinutes(guess, timeZone) * MIN_MS;
  // second pass settles zones whose offset differs at the resolved instant (DST edges)
  result = guess - zoneOffsetMinutes(result, timeZone) * MIN_MS;
  return result;
}

/** Whole calendar days from `fromMs` to `toMs`, counting local dates in the zone (negative if toMs is earlier). */
export function calendarDaysBetween(fromMs: number, toMs: number, timeZone: string): number {
  const a = Date.parse(`${localDate(fromMs, timeZone)}T00:00:00Z`);
  const b = Date.parse(`${localDate(toMs, timeZone)}T00:00:00Z`);
  return Math.round((b - a) / DAY_MS);
}

export function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

/** Day key of a local date: mon..sun. */
export const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
export type DayKey = (typeof DAY_KEYS)[number];
export function dayKeyOf(date: string): DayKey {
  return DAY_KEYS[new Date(`${date}T00:00:00Z`).getUTCDay()]!;
}

/** Adds one billing interval (calendar-aware for month/year, clamping the day). */
export function addInterval(fromMs: number, interval: EntityTypes['prices']['interval'], count = 1): number {
  const d = new Date(fromMs);
  switch (interval) {
    case 'day': return fromMs + count * DAY_MS;
    case 'week': return fromMs + 7 * count * DAY_MS;
    case 'month':
    case 'year': {
      const months = interval === 'year' ? 12 * count : count;
      const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1, d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds()));
      const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
      target.setUTCDate(Math.min(d.getUTCDate(), lastDay));
      return target.getTime();
    }
    case 'one_time': return fromMs;
  }
}

export function nowMs(ctx: { clock: Clock }): number { return ctx.clock.now().getTime(); }

/* ------------------------------------------------------------------ */
/* Scheduling                                                          */
/* ------------------------------------------------------------------ */

export const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'HH:MM, 24-hour');
export const windowSchema = z.object({ start: hhmm, end: hhmm });
export type TimeWindow = z.infer<typeof windowSchema>;

/** Windows must have end > start and must not overlap within a day. */
export function assertWindows(windows: TimeWindow[], label: string): void {
  const sorted = [...windows].sort((a, b) => a.start.localeCompare(b.start));
  sorted.forEach((w, i) => {
    if (w.end <= w.start) throw new ActionError('VALIDATION', `${label}: window ${w.start}-${w.end} must end after it starts`);
    const next = sorted[i + 1];
    if (next && next.start < w.end) throw new ActionError('VALIDATION', `${label}: windows ${w.start}-${w.end} and ${next.start}-${next.end} overlap`);
  });
}

export interface Interval { start: number; end: number }
export function overlaps(a: Interval, b: Interval): boolean { return a.start < b.end && b.start < a.end; }

export function parseRange(startAt: string, endAt: string): Interval {
  const start = Date.parse(startAt);
  const end = Date.parse(endAt);
  if (Number.isNaN(start) || Number.isNaN(end)) throw new ActionError('VALIDATION', 'Invalid date-time');
  if (end <= start) throw new ActionError('VALIDATION', 'End must be after start');
  return { start, end };
}

export function availabilityFor(store: Store, calendarId: string): EntityTypes['availability'] | undefined {
  return store.c('availability').find((a) => a.calendarId === calendarId)[0];
}

export interface BusyItem { type: 'appointment' | 'block'; id: string; startAt: string; endAt: string; label: string; calendarId: string }

/**
 * Everything that occupies a host's time: booked appointments (the host's, across calendars; or this calendar's when it has no host)
 * and availability blocks of the calendar and of the other calendars the same host runs.
 */
export function busyItems(store: Store, opts: { calendarId: string; hostId: string | null; excludeAppointmentId?: string | undefined }): BusyItem[] {
  const out: BusyItem[] = [];
  for (const a of store.c('appointments').all()) {
    if (a.status !== 'booked' || a.id === opts.excludeAppointmentId) continue;
    const mine = opts.hostId !== null ? a.hostId === opts.hostId : a.calendarId === opts.calendarId;
    if (mine) out.push({ type: 'appointment', id: a.id, startAt: a.startAt, endAt: a.endAt, label: a.title, calendarId: a.calendarId });
  }
  const calIds = new Set<string>([opts.calendarId]);
  if (opts.hostId !== null) for (const c of store.c('calendars').find((c) => c.hostId === opts.hostId)) calIds.add(c.id);
  for (const av of store.c('availability').all()) {
    if (!calIds.has(av.calendarId)) continue;
    for (const b of av.blocks) out.push({ type: 'block', id: b.id, startAt: b.startAt, endAt: b.endAt, label: b.reason, calendarId: av.calendarId });
  }
  return out;
}

export function findConflicts(
  store: Store, opts: { calendarId: string; hostId: string | null; range: Interval; excludeAppointmentId?: string | undefined },
): BusyItem[] {
  return busyItems(store, opts).filter((b) => overlaps(opts.range, { start: Date.parse(b.startAt), end: Date.parse(b.endAt) }));
}

export function throwIfConflict(items: BusyItem[]): void {
  if (items.length === 0) return;
  const first = items[0]!;
  throw new ActionError('CONFLICT', `Time conflicts with ${first.type === 'block' ? `blocked time "${first.label}"` : `appointment ${first.id}`} (${first.startAt} to ${first.endAt})`, {
    conflicts: items,
  });
}

/* ------------------------------------------------------------------ */
/* Money                                                               */
/* ------------------------------------------------------------------ */

export const lineInput = z.object({
  productId: z.string().optional().describe('products id; if unitAmountMinor is omitted the product default price is used'),
  description: z.string().min(1).max(300).optional().describe('defaults to the product name'),
  quantity: z.number().int().positive().max(100000).default(1),
  unitAmountMinor: minor.nonnegative().optional().describe('price per unit in minor units'),
});
export type LineInput = z.infer<typeof lineInput>;

export function nextLineId(lines: LineItem[]): string {
  let n = lines.length + 1;
  const ids = new Set(lines.map((l) => l.id));
  while (ids.has(`li_${n}`)) n += 1;
  return `li_${n}`;
}

/** Resolves a line input into a stored line item (product lookups, default price, currency check). */
export function buildLine(store: Store, input: LineInput, currency: string, existing: LineItem[]): LineItem {
  let description = input.description;
  let unit = input.unitAmountMinor;
  if (input.productId) {
    const product = store.c('products').get(input.productId);
    if (!product) throw new ActionError('NOT_FOUND', `products ${input.productId} not found`, { entity: 'products', id: input.productId });
    if (product.archived) throw new ActionError('GUARD_FAILED', `Product ${product.name} is archived`);
    description ??= product.name;
    if (unit === undefined) {
      const price = product.defaultPriceId ? store.c('prices').get(product.defaultPriceId) : undefined;
      if (!price) throw new ActionError('VALIDATION', `Product ${product.name} has no default price; pass unitAmountMinor`);
      if (price.currency !== currency) throw new ActionError('VALIDATION', `Default price of ${product.name} is in ${price.currency}, not ${currency}`);
      unit = price.amountMinor;
    }
  }
  if (description === undefined) throw new ActionError('VALIDATION', 'A line item needs a description or a productId');
  if (unit === undefined) throw new ActionError('VALIDATION', 'A line item needs unitAmountMinor or a productId with a default price');
  const all = [...existing];
  const line: LineItem = { id: nextLineId(all), productId: input.productId ?? null, description, quantity: input.quantity, unitAmountMinor: unit };
  return line;
}

export function buildLines(store: Store, inputs: LineInput[], currency: string): LineItem[] {
  const lines: LineItem[] = [];
  for (const i of inputs) lines.push(buildLine(store, i, currency, lines));
  return lines;
}

export function subtotalOf(lines: LineItem[]): number {
  return lines.reduce((s, l) => s + l.quantity * l.unitAmountMinor, 0);
}

export function checkDiscount(discountMinor: number, subtotal: number): void {
  if (discountMinor < 0) throw new ActionError('VALIDATION', 'Discount cannot be negative');
  if (discountMinor > subtotal) throw new ActionError('VALIDATION', `Discount ${discountMinor} exceeds the subtotal ${subtotal}`);
}

export function taxFor(subtotal: number, discountMinor: number, ratePercent: number): number {
  return Math.round(((subtotal - discountMinor) * ratePercent) / 100);
}

/** Next sequential document number: scans existing numbers `PREFIX-n` and adds one. */
export function nextNumber(numbers: string[], prefix: string, start: number): string {
  let max = start - 1;
  for (const n of numbers) {
    const m = new RegExp(`^${prefix}-(\\d+)$`).exec(n);
    if (m?.[1] !== undefined) max = Math.max(max, Number(m[1]));
  }
  return `${prefix}-${max + 1}`;
}

export function balanceOf(inv: EntityTypes['invoices']): number {
  return inv.total - inv.amountPaid;
}

/* ------------------------------------------------------------------ */
/* Simulated outbound email                                            */
/* ------------------------------------------------------------------ */

/** Writes an outbound email record (status sent) plus its outbox item, honouring the idempotency key. */
export function sendSimulatedEmail(
  ctx: Ctx,
  spec: { contactId: string; purpose: EntityTypes['emailMessages']['purpose']; relatedEntity: { entity: string; id: string }; subject: string; body: string },
): EntityTypes['emailMessages'] {
  const key = ctx.idempotencyKey;
  if (key !== undefined) {
    const existingId = ctx.store.idempotency.get(key);
    const existing = existingId === undefined ? undefined : ctx.store.c('emailMessages').get(existingId);
    if (existing) return existing;
  }
  const contact = ctx.store.c('contacts').require(spec.contactId);
  assertCanEmail(contact); // same consent rules as M13 Send email: unsubscribed, email off, archived, no address
  const nowIso = ctx.clock.now().toISOString();
  const msg = ctx.store.c('emailMessages').insert({
    conversationId: null, contactId: contact.id, direction: 'outbound', status: 'sent', purpose: spec.purpose, relatedEntity: spec.relatedEntity,
    subject: spec.subject, body: spec.body, from: BUSINESS_EMAIL, to: contact.email, sentAt: nowIso, scheduledAt: null, deliveredAt: null, failureReason: null,
  });
  emitExternal(ctx, 'email', { messageId: msg.id, to: msg.to });
  if (key !== undefined) ctx.store.idempotency.set(key, msg.id);
  return msg;
}
