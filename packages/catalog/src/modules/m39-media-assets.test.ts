import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';
import mod from '././m39-media-assets.ts';

let store: Store;
let ctx: HandlerContext<Store>;
beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any
const nameList = (): string[] => mod.actions.map((a) => a.name);
const mkProduct = (over: Record<string, unknown> = {}): { id: string } => {
  const p = store.c('products').insert({ name: 'T', description: '', sku: null, inventory: 10, trackInventory: false, variants: [], taxCategory: null, defaultPriceId: null, archived: false, ...over } as never);
  const pr = store.c('prices').insert({ productId: p.id, label: 'std', amountMinor: 1000, currency: 'USD', interval: 'one_time', trialDays: null, archived: false });
  return store.c('products').update(p.id, { defaultPriceId: pr.id }).after!;
};

const mkAsset = (name = 'a.png', folder = 'f'): { id: string; url: string; version: number } => store.c('mediaAssets').insert({
  name, folder, mimeType: 'image/png', sizeBytes: 10, altText: '', url: `https://cdn.acme-demo.test/${folder}/${name}`, version: 1, accessLinkExpiresAt: null, uploadedAt: store.clock.now().toISOString(),
});
const unreferenced = (): string => {
  for (const m of store.c('mediaAssets').all()) {
    const blob = JSON.stringify([store.c('landingPages').all(), store.c('blogPosts').all(), store.c('websites').all(), store.c('lessons').all(), store.c('products').all()]);
    if (!blob.includes(m.id)) return m.id;
  }
  throw new Error('no unreferenced seed asset');
};

describe('M39 Media Assets', () => {
  it('has the 10 catalog actions with exact names and risk tags', () => {
    expect(nameList()).toEqual(['Upload media asset', 'Get asset metadata', 'Search media assets', 'Rename media asset', 'Set asset alt text', 'Move asset to folder',
      'Replace asset file', 'List asset references', 'Generate asset access link', 'Delete unreferenced asset']);
    expect(act('M39.A08').risk).toBe('read');
    expect(act('M39.A09').risk).toBe('external');
    expect(act('M39.A10').risk).toBe('destructive');
  });

  it('upload creates a v1 asset with generated url; names are unique per folder (rename and move too)', async () => {
    const a = await run('M39.A01', { name: 'logo.png', folder: 'brand', mimeType: 'image/png', sizeBytes: 100 });
    expect(a).toMatchObject({ version: 1, url: 'https://cdn.acme-demo.test/brand/logo.png', uploadedAt: store.clock.now().toISOString() });
    await expect(run('M39.A01', { name: 'LOGO.png', folder: 'brand', mimeType: 'image/png', sizeBytes: 1 })).rejects.toMatchObject({ code: 'CONFLICT' });
    const b = await run('M39.A01', { name: 'logo.png', folder: 'other', mimeType: 'image/png', sizeBytes: 1 });
    await expect(run('M39.A06', { id: b.id, folder: 'brand' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M39.A04', { id: b.id, name: 'x/y.png' })).rejects.toThrow();
    const c = await run('M39.A01', { name: 'c.png', folder: 'brand', mimeType: 'image/png', sizeBytes: 1 });
    await expect(run('M39.A04', { id: c.id, name: 'logo.png' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await run('M39.A04', { id: c.id, name: 'd.png' })).name).toBe('d.png');
    expect((await run('M39.A06', { id: c.id, folder: 'moved' })).folder).toBe('moved');
  });

  it('replace bumps the version and keeps the MIME family', async () => {
    const a = mkAsset();
    expect(await run('M39.A07', { id: a.id, sizeBytes: 99 })).toMatchObject({ version: 2, sizeBytes: 99 });
    await expect(run('M39.A07', { id: a.id, sizeBytes: 1, mimeType: 'video/mp4' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect((await run('M39.A07', { id: a.id, sizeBytes: 1, mimeType: 'image/jpeg' })).mimeType).toBe('image/jpeg');
  });

  it('references scan landing pages, blogs, websites, lessons and products', async () => {
    const a = mkAsset();
    expect(await run('M39.A08', { id: a.id })).toMatchObject({ count: 0, references: [] });
    store.c('landingPages').insert({ name: 'LP', slug: 'lp-ref', status: 'draft', sections: [{ id: 's1', order: 0, type: 'hero', content: 'x', mediaId: a.id }], formId: null, seo: { title: '', description: '', keywords: [] } });
    store.c('blogPosts').insert({ title: 'B', slug: 'b-ref', body: '', authorId: null, categories: [], coverMediaId: a.id, seo: { title: '', description: '', keywords: [] }, status: 'draft', scheduledAt: null, publishedAt: null });
    const lesson = store.c('lessons').all()[0]!;
    store.c('lessons').update(lesson.id, { mediaIds: [a.id] });
    const prod = mkProduct({ description: `see ${a.id} for the image` });
    const refs = (await run('M39.A08', { id: a.id })).references as { entity: string; id: string; field: string }[];
    expect(refs.map((r) => r.entity).sort()).toEqual(['blogPosts', 'landingPages', 'lessons', 'products']);
    expect(refs.find((r) => r.entity === 'products')!.id).toBe(prod.id);
    expect(refs.find((r) => r.entity === 'landingPages')!.field).toBe('sections[0].mediaId');
    await expect(run('M39.A08', { id: 'med_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('delete: GUARD_FAILED when referenced (store unchanged), succeeds when unreferenced', async () => {
    const a = mkAsset();
    store.c('blogPosts').insert({ title: 'B', slug: 'b-ref', body: '', authorId: null, categories: [], coverMediaId: a.id, seo: { title: '', description: '', keywords: [] }, status: 'draft', scheduledAt: null, publishedAt: null });
    const h = store.hash();
    await expect(run('M39.A10', { id: a.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(store.hash()).toBe(h);
    const free = unreferenced();
    expect(await run('M39.A10', { id: free })).toMatchObject({ id: free, deleted: true });
    expect(store.c('mediaAssets').get(free)).toBeUndefined();
    await expect(run('M39.A10', { id: free })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('access link is deterministic, expires from the clock, and records the expiry', async () => {
    const a = mkAsset();
    const l1 = await run('M39.A09', { id: a.id, expiresInMinutes: 30 });
    const l2 = await run('M39.A09', { id: a.id, expiresInMinutes: 30 });
    expect(l1).toEqual(l2);
    expect(l1.expiresAt).toBe(new Date(store.clock.now().getTime() + 30 * 60_000).toISOString());
    expect(l1.url).toMatch(/^https:\/\/cdn\.acme-demo\.test\/f\/a\.png\?expires=.+&sig=[0-9a-f]{32}$/);
    expect(store.c('mediaAssets').require(a.id).accessLinkExpiresAt).toBe(l1.expiresAt);
    expect((await run('M39.A09', { id: a.id, expiresInMinutes: 31 })).url).not.toBe(l1.url);
    await run('M39.A07', { id: a.id, sizeBytes: 5 });
    expect((await run('M39.A09', { id: a.id, expiresInMinutes: 30 })).url).not.toBe(l1.url);
  });

  it('search: mimeFamily and missingAltText', async () => {
    const pdfs = await run('M39.A03', { mimeFamily: 'application', limit: 200 });
    expect(pdfs.total).toBe(store.c('mediaAssets').count((m) => m.mimeType.startsWith('application/')));
    const noAlt = await run('M39.A03', { missingAltText: true, limit: 200 });
    expect(noAlt.total).toBe(store.c('mediaAssets').count((m) => m.altText.trim() === ''));
    expect((await run('M39.A05', { id: noAlt.items[0].id, altText: 'A cat' })).altText).toBe('A cat');
  });
});
