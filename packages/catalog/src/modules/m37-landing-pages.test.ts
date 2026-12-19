import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';
import mod from '././m37-landing-pages.ts';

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

describe('M37 Landing Pages', () => {
  it('has the 10 catalog actions with exact names and risk tags', () => {
    expect(nameList()).toEqual(['Create landing page', 'Get landing page', 'Search landing pages', 'Update page content', 'Add page section', 'Reorder page sections',
      'Attach form to page', 'Set page SEO metadata', 'Publish landing page', 'Unpublish landing page']);
    expect(act('M37.A09').risk).toBe('external');
    expect(act('M37.A10').risk).toBe('destructive');
  });

  it('create: slug defaults from name and must be unique; form must exist', async () => {
    const p = await run('M37.A01', { name: 'Big Sale 2026!' });
    expect(p).toMatchObject({ slug: 'big-sale-2026', status: 'draft', sections: [] });
    await expect(run('M37.A01', { name: 'Other', slug: 'big-sale-2026' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M37.A01', { name: 'F', formId: 'frm_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('publish needs >= 1 section; unpublish only when published', async () => {
    const p = await run('M37.A01', { name: 'Page' });
    await expect(run('M37.A09', { id: p.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M37.A10', { id: p.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    await run('M37.A05', { id: p.id, type: 'hero', content: 'Hello' });
    expect((await run('M37.A09', { id: p.id })).status).toBe('published');
    expect((await run('M37.A10', { id: p.id })).status).toBe('unpublished');
    expect((await run('M37.A09', { id: p.id })).status).toBe('published');
  });

  it('sections: positional insert, media ref check, reorder is a permutation, content edit targets a section', async () => {
    const p = await run('M37.A01', { name: 'Page' });
    await run('M37.A05', { id: p.id, type: 'hero', content: 'a' });
    await run('M37.A05', { id: p.id, type: 'cta', content: 'c' });
    const p3 = await run('M37.A05', { id: p.id, type: 'benefits', content: 'b', position: 1, mediaId: store.c('mediaAssets').all()[0]!.id });
    expect(p3.sections.map((s: { type: string; order: number }) => [s.type, s.order])).toEqual([['hero', 0], ['benefits', 1], ['cta', 2]]);
    await expect(run('M37.A05', { id: p.id, type: 'x', content: 'x', mediaId: 'med_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const ids = p3.sections.map((s: { id: string }) => s.id);
    const re = await run('M37.A06', { id: p.id, sectionIds: [ids[2], ids[0], ids[1]] });
    expect(re.sections.map((s: { id: string }) => s.id)).toEqual([ids[2], ids[0], ids[1]]);
    await expect(run('M37.A06', { id: p.id, sectionIds: [ids[0], ids[1]] })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M37.A06', { id: p.id, sectionIds: [ids[0], ids[1], 'sec_x'] })).rejects.toMatchObject({ code: 'VALIDATION' });
    const edited = await run('M37.A04', { id: p.id, sectionId: ids[0], content: 'New copy', name: 'Renamed' });
    expect(edited.name).toBe('Renamed');
    expect(edited.sections.find((s: { id: string }) => s.id === ids[0]).content).toBe('New copy');
    await expect(run('M37.A04', { id: p.id, sectionId: 'nope', content: 'x' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(run('M37.A04', { id: p.id, sectionId: ids[0] })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M37.A04', { id: p.id })).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('attach form, SEO and hasForm filter', async () => {
    const p = await run('M37.A01', { name: 'Page' });
    const form = store.c('forms').all()[0]!;
    expect((await run('M37.A07', { id: p.id, formId: form.id })).formId).toBe(form.id);
    await expect(run('M37.A07', { id: p.id, formId: 'frm_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await run('M37.A08', { id: p.id, seo: { title: 'T', description: 'D', keywords: [] } })).seo.title).toBe('T');
    const withForm = await run('M37.A03', { hasForm: true, limit: 200 });
    expect(withForm.total).toBe(store.c('landingPages').count((x) => x.formId !== null));
  });
});
