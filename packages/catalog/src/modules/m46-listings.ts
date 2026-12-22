/**
 * M46 Business Listings. Catalog: "Manage business profiles in simulated directories."
 * Sync definition (D-09): a draft listing is "pending" (never published). A published listing is "pending" when any
 * listing field was edited after the last publish (edits flag syncStatus=pending, and updatedAt > lastSyncedAt), "error" when
 * the last sync failed, otherwise "synced".
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import {
  defineModule, getAction, searchAction, createAction, patchAction, customAction,
  eq, inList, derived, assertRef, emitExternal,
} from '../factories/index.ts';
import { ENTITIES } from '@askai/store';
import type { EntityTypes } from '@askai/store';

type Listing = EntityTypes['businessListings'];

const addressSchema = z.object({
  line1: z.string().min(1), city: z.string().min(1), state: z.string(), postalCode: z.string(), country: z.string().min(2),
});
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const HOURS_RE = /^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/;
const hoursSchema = z.record(z.string(), z.string()).describe('day (mon..sun) -> "HH:MM-HH:MM" or "closed"');
const phoneSchema = z.string().regex(/^[+\d][\d\s().-]{5,24}$/, 'invalid phone number');
const syncStatus = z.enum(['pending', 'synced', 'error']);

function checkHours(hours: Record<string, string>): void {
  for (const [day, v] of Object.entries(hours)) {
    if (!(DAYS as readonly string[]).includes(day)) throw new ActionError('VALIDATION', `Unknown day "${day}"; use ${DAYS.join(', ')}`);
    if (v !== 'closed' && !HOURS_RE.test(v)) throw new ActionError('VALIDATION', `Hours for ${day} must be "HH:MM-HH:MM" or "closed", got "${v}"`);
  }
}

/** Field edit: also flags a published listing as having unsynced changes. */
const dirty = (l: Listing): Partial<Listing> => (l.status === 'published' ? { syncStatus: 'pending' as const } : {});

/** Derived sync state, see header. */
export function deriveSync(l: Listing): { syncStatus: z.infer<typeof syncStatus>; pendingChanges: boolean; reason: string } {
  if (l.status === 'draft' || l.lastSyncedAt === null) return { syncStatus: 'pending', pendingChanges: true, reason: 'never published' };
  if (l.syncStatus === 'error') return { syncStatus: 'error', pendingChanges: true, reason: 'last sync failed; publish again to retry' };
  if (l.syncStatus === 'pending' || Date.parse(l.updatedAt) > Date.parse(l.lastSyncedAt)) {
    return { syncStatus: 'pending', pendingChanges: true, reason: 'edited since last publish' };
  }
  return { syncStatus: 'synced', pendingChanges: false, reason: 'no changes since last publish' };
}

export default defineModule({
  id: 'M46',
  key: 'business_listings',
  name: 'Business Listings',
  description: 'Manage business profiles in simulated directories.',
  entity: 'businessListings',
  actions: [
    createAction({
      id: 'M46.A01', name: 'Create business listing',
      description: 'Create a draft business profile (name, address, phone, hours, categories) for a directory. Not visible in the directory until published. One listing per name per directory.',
      synonyms: ['add business profile', 'new directory listing', 'set up google business listing', 'list our business'],
      overlapGroup: 'create',
      useWhen: 'Creating a directory listing. To push it live use Publish listing to simulated directory.',
      entity: 'businessListings',
      input: z.object({
        name: z.string().min(1).max(160), address: addressSchema, phone: phoneSchema,
        hours: hoursSchema.optional(), categories: z.array(z.string().min(1).max(60)).max(10).optional(),
        directory: z.string().min(1).max(60).describe('e.g. "Google Business", "Yelp", "Bing Places"'),
      }),
      validate: (i, ctx) => {
        if (i.hours) checkHours(i.hours);
        if (ctx.store.c('businessListings').count((l) => l.directory === i.directory && l.name.toLowerCase() === i.name.trim().toLowerCase()) > 0) {
          throw new ActionError('CONFLICT', `A listing named "${i.name}" already exists in ${i.directory}`);
        }
      },
      build: (i) => ({
        name: i.name.trim(), address: i.address, phone: i.phone, hours: i.hours ?? {}, categories: [...new Set(i.categories ?? [])],
        directory: i.directory, status: 'draft' as const, syncStatus: 'pending' as const, lastSyncedAt: null,
      }),
    }),

    getAction({
      id: 'M46.A02', name: 'Get listing details',
      description: 'Fetch one business listing by id with address, phone, hours, categories and sync fields.',
      synonyms: ['show listing', 'listing info', 'open business profile'],
      overlapGroup: 'get',
      useWhen: 'You have a listing id. For whether it is up to date use Get listing sync status.',
      entity: 'businessListings',
    }),

    searchAction({
      id: 'M46.A03', name: 'Search business listings',
      description: 'Find listings by name, directory, status, stored sync status, city or category.',
      synonyms: ['list business profiles', 'which listings are published', 'listings in a city', 'directory listings'],
      overlapGroup: 'search',
      useWhen: 'Looking for business listings (directory profiles), not companies/CRM accounts.',
      entity: 'businessListings',
      textFields: ['name', 'phone'],
      filters: {
        directory: eq('directory', z.string()),
        status: eq('status', z.enum(['draft', 'published'])),
        syncStatus: eq('syncStatus', syncStatus),
        syncStatuses: inList('syncStatus', z.array(syncStatus)),
        city: derived(z.string(), (r, v) => (r as Listing).address.city.toLowerCase() === v.toLowerCase()),
        category: derived(z.string(), (r, v) => (r as Listing).categories.some((c) => c.toLowerCase() === v.toLowerCase())),
      },
      defaultSort: (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
    }),

    patchAction({
      id: 'M46.A04', name: 'Update listing name',
      description: "Change a listing's business name. A published listing is flagged as out of sync until republished.",
      synonyms: ['rename listing', 'change business name on listing', 'edit listing title'],
      overlapGroup: 'rename',
      useWhen: 'Renaming a directory listing.',
      entity: 'businessListings',
      input: z.object({ id: z.string(), name: z.string().min(1).max(160) }),
      guard: (l, i, ctx) => {
        if (ctx.store.c('businessListings').count((x) => x.id !== l.id && x.directory === l.directory && x.name.toLowerCase() === i.name.trim().toLowerCase()) > 0) {
          throw new ActionError('CONFLICT', `A listing named "${i.name}" already exists in ${l.directory}`);
        }
      },
      apply: (l, i) => ({ name: i.name.trim(), ...dirty(l) }),
    }),

    patchAction({
      id: 'M46.A05', name: 'Update listing address',
      description: "Change a listing's street address. A published listing is flagged as out of sync until republished.",
      synonyms: ['change listing location', 'move business address', 'edit address on listing'],
      entity: 'businessListings',
      input: z.object({ id: z.string(), address: addressSchema }),
      apply: (l, i) => ({ address: i.address, ...dirty(l) }),
    }),

    patchAction({
      id: 'M46.A06', name: 'Update listing phone',
      description: "Change a listing's phone number. A published listing is flagged as out of sync until republished.",
      synonyms: ['change listing phone number', 'edit business phone', 'new phone on listing'],
      entity: 'businessListings',
      input: z.object({ id: z.string(), phone: phoneSchema }),
      apply: (l, i) => ({ phone: i.phone, ...dirty(l) }),
    }),

    patchAction({
      id: 'M46.A07', name: 'Set listing business hours',
      description: 'Set opening hours per day (mon..sun) as "HH:MM-HH:MM" or "closed". Only the days you pass are changed; others are kept.',
      synonyms: ['change opening hours', 'update business hours', 'set holiday hours', 'open times on listing'],
      entity: 'businessListings',
      input: z.object({ id: z.string(), hours: hoursSchema }),
      guard: (_l, i) => {
        if (Object.keys(i.hours).length === 0) throw new ActionError('VALIDATION', 'Provide hours for at least one day');
        checkHours(i.hours);
      },
      apply: (l, i) => ({ hours: { ...l.hours, ...i.hours }, ...dirty(l) }),
    }),

    patchAction({
      id: 'M46.A08', name: 'Set listing categories',
      description: 'Replace the categories of a listing (1-10). A published listing is flagged as out of sync until republished.',
      synonyms: ['change business categories', 'tag listing category', 'update listing category'],
      entity: 'businessListings',
      input: z.object({ id: z.string(), categories: z.array(z.string().min(1).max(60)).min(1).max(10) }),
      apply: (l, i) => ({ categories: [...new Set(i.categories)], ...dirty(l) }),
    }),

    customAction({
      id: 'M46.A09', name: 'Publish listing to simulated directory',
      description: 'Push a listing live to its (simulated) directory. External. Requires address, phone, hours and at least one category. If the listing is already published with no changes since, it fails with CONFLICT; otherwise it marks the listing synced.',
      synonyms: ['sync listing to directory', 'push listing live', 'update directory with listing', 'go live on google business'],
      overlapGroup: 'publish',
      useWhen: 'Pushing a business listing to its directory.',
      needs: ['M46.A03'],
      kind: 'transition', entity: 'businessListings', risk: 'external', idempotent: false,
      input: z.object({ id: z.string().describe('businessListings id') }),
      output: ENTITIES.businessListings.schema,
      handler: (i, ctx) => {
        const l = assertRef(ctx.store, 'businessListings', i.id);
        const missing: string[] = [];
        if (!l.address.line1) missing.push('address');
        if (!l.phone) missing.push('phone');
        if (Object.keys(l.hours).length === 0) missing.push('hours');
        if (l.categories.length === 0) missing.push('categories');
        if (missing.length > 0) throw new ActionError('GUARD_FAILED', `Listing ${l.id} is incomplete: missing ${missing.join(', ')}`, { missing });
        if (l.status === 'published' && !deriveSync(l).pendingChanges) throw new ActionError('CONFLICT', `Listing ${l.id} is already published and in sync`);
        emitExternal(ctx, 'publish', {
          kind: 'business_listing', listingId: l.id, directory: l.directory,
          profile: { name: l.name, address: l.address, phone: l.phone, hours: l.hours, categories: l.categories },
        });
        const now = ctx.clock.now().toISOString();
        return ctx.store.c('businessListings').update(l.id, { status: 'published', syncStatus: 'synced', lastSyncedAt: now, updatedAt: now }).after!;
      },
    }),

    customAction({
      id: 'M46.A10', name: 'Get listing sync status',
      description: 'Report whether a listing is up to date in its directory: synced, pending (never published or edited since the last publish) or error, with the reason and last sync time.',
      synonyms: ['is listing in sync', 'listing out of date', 'has the directory been updated', 'check listing sync'],
      needs: ['M46.A03'],
      entity: 'businessListings', risk: 'read',
      input: z.object({ id: z.string().describe('businessListings id') }),
      output: z.object({
        id: z.string(), directory: z.string(), status: z.enum(['draft', 'published']), syncStatus, pendingChanges: z.boolean(),
        reason: z.string(), lastSyncedAt: z.string().nullable(),
      }),
      handler: (i, ctx) => {
        const l = assertRef(ctx.store, 'businessListings', i.id);
        const d = deriveSync(l);
        return { id: l.id, directory: l.directory, status: l.status, ...d, lastSyncedAt: l.lastSyncedAt };
      },
    }),
  ],
});
