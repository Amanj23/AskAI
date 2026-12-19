import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';

let store: Store;
let ctx: HandlerContext<Store>;
beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});
import mod from './m41-lessons.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any

describe('M41 Lessons', () => {
  it('has the 10 catalog actions with exact names and D-12 risk tags', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Create lesson', 'Get lesson details', 'Search lessons', 'Update lesson content', 'Attach lesson media',
      'Move lesson to course section', 'Set lesson release schedule', 'Set lesson completion criteria', 'Publish lesson', 'Unpublish lesson',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M41.A02': 'read', 'M41.A03': 'read', 'M41.A09': 'external', 'M41.A10': 'destructive' });
  });

  it('create: draft, validates section belongs to course, appends order', async () => {
    const course = store.c('courses').all()[0]!;
    const other = store.c('courses').all()[1]!;
    const last = Math.max(...store.c('lessons').find((l) => l.courseId === course.id).map((l) => l.order));
    const l = await run('M41.A01', { courseId: course.id, sectionId: course.sections[0]!.id, title: 'Intro' });
    expect(l).toMatchObject({ status: 'draft', order: last + 1, releaseAt: null, completionCriteria: { type: 'view' } });
    await expect(run('M41.A01', { courseId: course.id, sectionId: other.sections[0]!.id, title: 'x' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M41.A01', { courseId: 'crs_9999', title: 'x' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('search: released filter follows the clock', async () => {
    const future = store.c('lessons').find((l) => l.releaseAt !== null)[0]!;
    const now = store.clock.now().getTime();
    const pending = await run('M41.A03', { released: false, limit: 200 });
    expect(pending.total).toBe(store.c('lessons').count((l) => l.releaseAt !== null && Date.parse(l.releaseAt) > now));
    expect(pending.items.map((x: { id: string }) => x.id)).toContain(future.id);
    const released = await run('M41.A03', { released: true, limit: 200 });
    expect(released.total + pending.total).toBe(store.c('lessons').count());
  });

  it('release schedule: set and clear', async () => {
    const l = store.c('lessons').all()[0]!;
    expect((await run('M41.A07', { id: l.id, releaseAt: '2027-01-05T09:00:00+05:30' })).releaseAt).toBe('2027-01-05T09:00:00+05:30');
    expect((await run('M41.A07', { id: l.id, releaseAt: null })).releaseAt).toBeNull();
  });

  it('completion criteria require their parameter', async () => {
    const l = store.c('lessons').all()[0]!;
    await expect(run('M41.A08', { id: l.id, type: 'time' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M41.A08', { id: l.id, type: 'quiz' })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect((await run('M41.A08', { id: l.id, type: 'quiz', passScore: 80 })).completionCriteria).toEqual({ type: 'quiz', minSeconds: null, passScore: 80 });
    expect((await run('M41.A08', { id: l.id, type: 'view', passScore: 80 })).completionCriteria).toEqual({ type: 'view', minSeconds: null, passScore: null });
  });

  it('attach media dedupes and checks references', async () => {
    const l = store.c('lessons').all()[0]!;
    const m = store.c('mediaAssets').all()[0]!;
    const a = await run('M41.A05', { id: l.id, mediaIds: [m.id] });
    const b = await run('M41.A05', { id: l.id, mediaIds: [m.id] });
    expect(b.mediaIds.filter((x: string) => x === m.id)).toHaveLength(1);
    expect(a.mediaIds).toContain(m.id);
    await expect(run('M41.A05', { id: l.id, mediaIds: ['med_9999'] })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('move to section: must be a section of the same course', async () => {
    const l = store.c('lessons').all()[0]!;
    const course = store.c('courses').require(l.courseId);
    const other = store.c('courses').all().find((c) => c.id !== course.id)!;
    await expect(run('M41.A06', { id: l.id, sectionId: other.sections[0]!.id })).rejects.toMatchObject({ code: 'VALIDATION' });
    const target = course.sections.find((s) => s.id !== l.sectionId)!;
    expect(await run('M41.A06', { id: l.id, sectionId: target.id, order: 7 })).toMatchObject({ sectionId: target.id, order: 7 });
    await expect(run('M41.A06', { id: l.id, sectionId: target.id })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('publish / unpublish lifecycle and guards', async () => {
    const draft = store.c('lessons').find((l) => l.status === 'draft')[0]!;
    const empty = await run('M41.A01', { courseId: draft.courseId, title: 'Empty' });
    await expect(run('M41.A09', { id: empty.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(await run('M41.A09', { id: draft.id })).toMatchObject({ status: 'published' });
    await expect(run('M41.A09', { id: draft.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await run('M41.A10', { id: draft.id })).toMatchObject({ status: 'unpublished' });
    await expect(run('M41.A10', { id: draft.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    const d2 = await run('M41.A01', { courseId: draft.courseId, title: 'Never published' });
    await expect(run('M41.A10', { id: d2.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
  });
});
