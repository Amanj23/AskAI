import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';
import mod from '././m38-blogs.ts';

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

const FUTURE = (h: number): string => new Date(store.clock.now().getTime() + h * 3600_000).toISOString();

describe('M38 Blogs', () => {
  it('has the 10 catalog actions with exact names and risk tags', () => {
    expect(nameList()).toEqual(['Create blog post', 'Get blog post', 'Search blog posts', 'Update blog post', 'Assign post author', 'Set post categories',
      'Set post SEO metadata', 'Schedule post publication', 'Publish post', 'Unpublish post']);
    expect(act('M38.A08').risk).toBe('external');
    expect(act('M38.A09').risk).toBe('external');
    expect(act('M38.A10').risk).toBe('destructive');
  });

  it('create: unique slug, deactivated author refused, cover must exist', async () => {
    const p = await run('M38.A01', { title: 'Hello World', body: 'x', categories: ['News'] });
    expect(p).toMatchObject({ slug: 'hello-world', status: 'draft' });
    await expect(run('M38.A01', { title: 'Hello  World!', body: 'y' })).rejects.toMatchObject({ code: 'CONFLICT' });
    const off = store.c('users').find((u) => u.status === 'deactivated')[0]!;
    await expect(run('M38.A01', { title: 'T2', authorId: off.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M38.A01', { title: 'T3', coverMediaId: 'med_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(run('M38.A05', { id: p.id, authorId: off.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('schedule must be in the future (clock), sets status and time; reschedule works; publish clears it', async () => {
    const p = await run('M38.A01', { title: 'Post', body: 'Body' });
    await expect(run('M38.A08', { id: p.id, scheduledAt: new Date(store.clock.now().getTime() - 1000).toISOString() })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M38.A08', { id: p.id, scheduledAt: store.clock.now().toISOString() })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(store.c('blogPosts').require(p.id).status).toBe('draft');
    const at = FUTURE(24);
    expect(await run('M38.A08', { id: p.id, scheduledAt: at })).toMatchObject({ status: 'scheduled', scheduledAt: at });
    const at2 = FUTURE(48);
    expect((await run('M38.A08', { id: p.id, scheduledAt: at2 })).scheduledAt).toBe(at2);
    const pub = await run('M38.A09', { id: p.id });
    expect(pub).toMatchObject({ status: 'published', scheduledAt: null, publishedAt: store.clock.now().toISOString() });
    await expect(run('M38.A08', { id: p.id, scheduledAt: FUTURE(5) })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
  });

  it('publish needs title and body; unpublish only published', async () => {
    const empty = await run('M38.A01', { title: 'Empty' });
    await expect(run('M38.A09', { id: empty.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M38.A08', { id: empty.id, scheduledAt: FUTURE(1) })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M38.A10', { id: empty.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    await run('M38.A04', { id: empty.id, body: 'Now with body' });
    await run('M38.A09', { id: empty.id });
    expect((await run('M38.A10', { id: empty.id })).status).toBe('unpublished');
    expect((await run('M38.A09', { id: empty.id })).status).toBe('published');
  });

  it('update validates slug uniqueness; categories dedupe; search by category and status', async () => {
    const a = await run('M38.A01', { title: 'A', body: 'a' });
    const b = await run('M38.A01', { title: 'B', body: 'b' });
    await expect(run('M38.A04', { id: b.id, slug: 'A' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M38.A04', { id: b.id })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect((await run('M38.A06', { id: a.id, categories: ['Tech', 'tech', 'Ops'] })).categories).toEqual(['Tech', 'Ops']);
    expect((await run('M38.A03', { category: 'ops' })).items.map((x: { id: string }) => x.id)).toEqual([a.id]);
    expect((await run('M38.A03', { statuses: ['draft'], limit: 200 })).total).toBe(store.c('blogPosts').count((x) => x.status === 'draft'));
    expect((await run('M38.A07', { id: a.id, seo: { title: 'T', description: 'D', keywords: ['k'] } })).seo.keywords).toEqual(['k']);
  });
});
