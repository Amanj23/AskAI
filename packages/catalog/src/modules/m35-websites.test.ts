import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';
import mod from '././m35-websites.ts';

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

describe('M35 Websites', () => {
  it('has the 10 catalog actions with exact names and risk tags', () => {
    expect(nameList()).toEqual(['Create website', 'Get website settings', 'List websites', 'Rename website', 'Add website page', 'Set website home page',
      'Update site navigation', 'Set site SEO defaults', 'Publish website', 'Unpublish website']);
    expect(act('M35.A09').risk).toBe('external');
    expect(act('M35.A10').risk).toBe('destructive');
  });

  it('create rejects a duplicate domain; publish needs a home page; first page becomes home', async () => {
    const w = await run('M35.A01', { name: 'Shop', domain: 'Shop.Example.test' });
    expect(w).toMatchObject({ domain: 'shop.example.test', status: 'draft', homePageId: null });
    await expect(run('M35.A01', { name: 'Dup', domain: 'shop.example.test' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M35.A09', { id: w.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(store.c('websites').require(w.id).status).toBe('draft');
    const w2 = await run('M35.A05', { id: w.id, title: 'Home' });
    expect(w2.homePageId).toBe(w2.pages[0].id);
    expect(await run('M35.A09', { id: w.id })).toMatchObject({ status: 'published' });
    await expect(run('M35.A09', { id: w.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await run('M35.A10', { id: w.id })).status).toBe('unpublished');
    await expect(run('M35.A10', { id: w.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await run('M35.A09', { id: w.id })).status).toBe('published');
  });

  it('pages: unique slugs; home page and navigation must reference the site pages', async () => {
    const w = await run('M35.A01', { name: 'S', domain: 's.example.test' });
    await run('M35.A05', { id: w.id, title: 'Home' });
    const w2 = await run('M35.A05', { id: w.id, title: 'About Us' });
    expect(w2.pages.map((p: { slug: string }) => p.slug)).toEqual(['home', 'about-us']);
    await expect(run('M35.A05', { id: w.id, title: 'About us' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M35.A06', { id: w.id, pageId: 'pg_nope' })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect((await run('M35.A06', { id: w.id, pageId: w2.pages[1].id })).homePageId).toBe(w2.pages[1].id);
    await expect(run('M35.A07', { id: w.id, navigation: [{ label: 'x', pageId: 'pg_nope' }] })).rejects.toMatchObject({ code: 'VALIDATION' });
    const other = store.c('websites').all().find((x) => x.id !== w.id)!;
    await expect(run('M35.A07', { id: w.id, navigation: [{ label: 'x', pageId: other.pages[0]!.id }] })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect((await run('M35.A07', { id: w.id, navigation: [{ label: 'About', pageId: w2.pages[1].id }] })).navigation).toHaveLength(1);
  });

  it('rename, SEO defaults and status filter', async () => {
    const w = store.c('websites').all()[0]!;
    expect((await run('M35.A04', { id: w.id, name: 'Renamed' })).name).toBe('Renamed');
    expect((await run('M35.A08', { id: w.id, seo: { title: 't', description: 'd', keywords: ['k'] } })).seo.title).toBe('t');
    expect((await run('M35.A03', { status: 'published' })).total).toBe(store.c('websites').count((x) => x.status === 'published'));
  });
});
