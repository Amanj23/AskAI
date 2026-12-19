import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';

let store: Store;
let ctx: HandlerContext<Store>;
beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});
import mod from './m46-listings.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any

import { deriveSync } from './m46-listings.ts';

const address = { line1: '1 Main St', city: 'Pune', state: 'MH', postalCode: '411001', country: 'IN' };
const mkListing = (over: Record<string, unknown> = {}) => run('M46.A01', {
  name: 'Acme Pune', address, phone: '+91 20 5555 0100', directory: 'Google Business', hours: { mon: '09:00-17:00' }, categories: ['Software'], ...over,
});

describe('M46 Business Listings', () => {
  it('has the 10 catalog actions with exact names and risk tags', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Create business listing', 'Get listing details', 'Search business listings', 'Update listing name', 'Update listing address',
      'Update listing phone', 'Set listing business hours', 'Set listing categories', 'Publish listing to simulated directory', 'Get listing sync status',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M46.A09': 'external', 'M46.A10': 'read', 'M46.A01': 'write', 'M46.A04': 'write' });
  });

  it('create: draft/pending, unique per directory, validates hours', async () => {
    const l = await mkListing();
    expect(l).toMatchObject({ status: 'draft', syncStatus: 'pending', lastSyncedAt: null });
    await expect(mkListing({ name: 'acme pune' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await mkListing({ directory: 'Yelp' })).toMatchObject({ directory: 'Yelp' });
    await expect(mkListing({ name: 'B', hours: { funday: '09:00-17:00' } })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(mkListing({ name: 'C', hours: { mon: '9-5' } })).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('search: city and category derived filters', async () => {
    await mkListing();
    const r = await run('M46.A03', { city: 'pune' });
    expect(r.total).toBe(1);
    const cat = await run('M46.A03', { category: 'Software' });
    expect(cat.total).toBe(store.c('businessListings').count((l) => l.categories.includes('Software')));
  });

  it('publish: external, requires completeness, marks synced', async () => {
    const l = await mkListing({ hours: {} });
    await expect(run('M46.A09', { id: l.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await run('M46.A07', { id: l.id, hours: { mon: '09:00-17:00', sat: 'closed' } });
    const before = store.outbox.count();
    const pub = await run('M46.A09', { id: l.id });
    expect(pub).toMatchObject({ status: 'published', syncStatus: 'synced', lastSyncedAt: store.clock.now().toISOString() });
    expect(store.outbox.count()).toBe(before + 1);
    expect(store.outbox.all().at(-1)).toMatchObject({ channel: 'publish', payload: { kind: 'business_listing', listingId: l.id } });
  });

  it('sync status derives from changes since the last publish', async () => {
    const l = await mkListing();
    expect(await run('M46.A10', { id: l.id })).toMatchObject({ syncStatus: 'pending', pendingChanges: true, reason: 'never published' });
    await run('M46.A09', { id: l.id });
    expect(await run('M46.A10', { id: l.id })).toMatchObject({ syncStatus: 'synced', pendingChanges: false });
    await expect(run('M46.A09', { id: l.id })).rejects.toMatchObject({ code: 'CONFLICT' });

    for (const [id, input] of [
      ['M46.A04', { name: 'Acme Pune East' }], ['M46.A05', { address: { ...address, line1: '2 Side St' } }],
      ['M46.A06', { phone: '+91 20 5555 0199' }], ['M46.A07', { hours: { tue: '10:00-16:00' } }], ['M46.A08', { categories: ['Consulting'] }],
    ] as const) {
      if ((await run('M46.A10', { id: l.id })).pendingChanges) await run('M46.A09', { id: l.id });
      expect((await run('M46.A10', { id: l.id })).syncStatus).toBe('synced');
      await run(id, { id: l.id, ...input });
      expect(await run('M46.A10', { id: l.id })).toMatchObject({ syncStatus: 'pending', pendingChanges: true, reason: 'edited since last publish' });
    }
    await run('M46.A09', { id: l.id });
    expect(await run('M46.A10', { id: l.id })).toMatchObject({ syncStatus: 'synced' });
  });

  it('timestamp comparison also flags edits made after the publish time', async () => {
    const l = store.c('businessListings').find((x) => x.syncStatus === 'synced' && x.lastSyncedAt !== null)[0]!;
    expect(deriveSync(l).syncStatus).toBe('synced');
    expect(deriveSync({ ...l, updatedAt: '2099-01-01T00:00:00.000Z' }).syncStatus).toBe('pending');
    expect(deriveSync({ ...l, syncStatus: 'error' })).toMatchObject({ syncStatus: 'error' });
  });

  it('hours merge by day and reject empty input', async () => {
    const l = await mkListing();
    const u = await run('M46.A07', { id: l.id, hours: { tue: '10:00-14:00' } });
    expect(u.hours).toEqual({ mon: '09:00-17:00', tue: '10:00-14:00' });
    await expect(run('M46.A07', { id: l.id, hours: {} })).rejects.toMatchObject({ code: 'VALIDATION' });
  });
});
