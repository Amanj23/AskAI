import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';
import mod from '././m40-courses.ts';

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

const mk = async (title: string): Promise<any> => run('M40.A01', { title }); // eslint-disable-line @typescript-eslint/no-explicit-any

describe('M40 Courses', () => {
  it('has the 10 catalog actions with exact names and risk tags', () => {
    expect(nameList()).toEqual(['Create course', 'Get course details', 'Search courses', 'Update course details', 'Add course section', 'Reorder course sections',
      'Assign course instructor', 'Set course prerequisites', 'Publish course', 'Archive course']);
    expect(act('M40.A09').risk).toBe('external');
    expect(act('M40.A10').risk).toBe('destructive');
  });

  it('create: unique title among live courses, deactivated instructor refused', async () => {
    const c = await mk('Intro to X');
    expect(c).toMatchObject({ status: 'draft', archived: false, sections: [], prerequisiteIds: [] });
    await expect(mk('intro to x')).rejects.toMatchObject({ code: 'CONFLICT' });
    const off = store.c('users').find((u) => u.status === 'deactivated')[0]!;
    await expect(run('M40.A01', { title: 'Y', instructorId: off.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M40.A07', { id: c.id, instructorId: off.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const active = store.c('users').find((u) => u.status === 'active')[0]!;
    expect((await run('M40.A07', { id: c.id, instructorId: active.id })).instructorId).toBe(active.id);
  });

  it('sections: add, duplicates refused, reorder is a permutation', async () => {
    const c = await mk('C');
    await run('M40.A05', { id: c.id, title: 'One' });
    const c2 = await run('M40.A05', { id: c.id, title: 'Two' });
    const c3 = await run('M40.A05', { id: c.id, title: 'Three' });
    expect(c3.sections.map((s: { order: number }) => s.order)).toEqual([0, 1, 2]);
    await expect(run('M40.A05', { id: c.id, title: 'one' })).rejects.toMatchObject({ code: 'CONFLICT' });
    const ids = c3.sections.map((s: { id: string }) => s.id);
    expect(c2.sections).toHaveLength(2);
    const re = await run('M40.A06', { id: c.id, sectionIds: [ids[2], ids[1], ids[0]] });
    expect(re.sections.map((s: { id: string; order: number }) => [s.id, s.order])).toEqual([[ids[2], 0], [ids[1], 1], [ids[0], 2]]);
    await expect(run('M40.A06', { id: c.id, sectionIds: [ids[0], ids[1]] })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M40.A06', { id: c.id, sectionIds: [ids[0], ids[0], ids[1]] })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M40.A06', { id: c.id, sectionIds: [...ids, 'extra'] })).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('prerequisites reject self, archived and circular chains (direct and transitive)', async () => {
    const a = await mk('A'); const b = await mk('B'); const c = await mk('C');
    await expect(run('M40.A08', { id: a.id, prerequisiteIds: [a.id] })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M40.A08', { id: a.id, prerequisiteIds: ['crs_9999'] })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await run('M40.A08', { id: b.id, prerequisiteIds: [a.id] }); // B requires A
    await run('M40.A08', { id: c.id, prerequisiteIds: [b.id, b.id] }); // C requires B (deduped)
    expect(store.c('courses').require(c.id).prerequisiteIds).toEqual([b.id]);
    await expect(run('M40.A08', { id: a.id, prerequisiteIds: [b.id] })).rejects.toMatchObject({ code: 'GUARD_FAILED' }); // A<-B<-A
    await expect(run('M40.A08', { id: a.id, prerequisiteIds: [c.id] })).rejects.toMatchObject({ code: 'GUARD_FAILED' }); // transitive
    expect(store.c('courses').require(a.id).prerequisiteIds).toEqual([]);
    await run('M40.A10', { id: a.id });
    await expect(run('M40.A08', { id: c.id, prerequisiteIds: [a.id] })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('publish needs >= 1 section with >= 1 lesson', async () => {
    const c = await mk('P');
    await expect(run('M40.A09', { id: c.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const withSec = await run('M40.A05', { id: c.id, title: 'S1' });
    await expect(run('M40.A09', { id: c.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    store.c('lessons').insert({ courseId: c.id, sectionId: null, title: 'orphan', content: '', order: 0, mediaIds: [], status: 'draft', releaseAt: null, completionCriteria: { type: 'view', minSeconds: null, passScore: null } });
    await expect(run('M40.A09', { id: c.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    store.c('lessons').insert({ courseId: c.id, sectionId: withSec.sections[0].id, title: 'L1', content: '', order: 0, mediaIds: [], status: 'draft', releaseAt: null, completionCriteria: { type: 'view', minSeconds: null, passScore: null } });
    expect((await run('M40.A09', { id: c.id })).status).toBe('published');
    await expect(run('M40.A09', { id: c.id })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('archive hides from default search and blocks edits; update validates', async () => {
    const c = await mk('Z');
    await expect(run('M40.A04', { id: c.id })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect((await run('M40.A04', { id: c.id, description: 'new' })).description).toBe('new');
    await run('M40.A10', { id: c.id });
    expect((await run('M40.A03', { query: 'Z', limit: 200 })).items.map((x: { id: string }) => x.id)).not.toContain(c.id);
    expect((await run('M40.A03', { includeArchived: true, limit: 200 })).items.map((x: { id: string }) => x.id)).toContain(c.id);
    await expect(run('M40.A04', { id: c.id, description: 'x' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M40.A09', { id: c.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M40.A10', { id: c.id })).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});
