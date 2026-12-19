import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';

let store: Store;
let ctx: HandlerContext<Store>;
beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});
import mod from './m42-enrollments.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any

import { isReleased } from './_shared-e.ts';

const published = (courseId: string) => store.c('lessons').find((l) => l.courseId === courseId && l.status === 'published');
const freshContact = (): string => store.c('contacts').all().find((c) => !store.c('enrollments').find((e) => e.contactId === c.id).length)!.id;
const course = () => store.c('courses').find((c) => c.status === 'published' && !c.archived && c.prerequisiteIds.length === 0)[0]!;

/** Enroll a fresh contact and return the enrollment with every lesson released and published (deterministic fixture). */
async function enrolled(): Promise<{ enr: { id: string; courseId: string }; lessons: { id: string }[] }> {
  const c = course();
  for (const l of store.c('lessons').find((x) => x.courseId === c.id)) store.c('lessons').update(l.id, { status: 'published', releaseAt: null });
  const enr = await run('M42.A01', { courseId: c.id, contactId: freshContact() });
  return { enr, lessons: published(c.id) };
}

describe('M42 Enrollments', () => {
  it('has the 10 catalog actions with exact names and risk tags', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Enroll learner in course', 'Get enrollment details', 'Search enrollments', 'Set enrollment expiry', 'Suspend enrollment',
      'Resume enrollment', 'Revoke enrollment', 'Record lesson completion', 'Get learner progress', 'Issue course completion certificate',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M42.A09': 'read', 'M42.A07': 'destructive', 'M42.A05': 'write', 'M42.A08': 'write' });
  });

  it('enroll: published course, no duplicates, prerequisites, future expiry', async () => {
    const c = course();
    const contactId = freshContact();
    const e = await run('M42.A01', { courseId: c.id, contactId });
    expect(e).toMatchObject({ status: 'active', completedLessonIds: [], certificateIssuedAt: null });
    await expect(run('M42.A01', { courseId: c.id, contactId })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M42.A01', { courseId: c.id, contactId: freshContact(), expiresAt: '2020-01-01T00:00:00Z' })).rejects.toMatchObject({ code: 'VALIDATION' });
    const draft = store.c('courses').find((x) => x.status === 'draft')[0];
    if (draft) await expect(run('M42.A01', { courseId: draft.id, contactId })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const pre = store.c('courses').insert({ ...c, id: undefined, title: 'Advanced', prerequisiteIds: [c.id] } as never);
    await expect(run('M42.A01', { courseId: pre.id, contactId: freshContact() })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('revoked learners can be re-enrolled; search expired derived filter', async () => {
    const { enr } = await enrolled();
    const e = store.c('enrollments').require(enr.id);
    await run('M42.A07', { id: e.id });
    expect(await run('M42.A01', { courseId: e.courseId, contactId: e.contactId })).toMatchObject({ status: 'active' });
    const now = store.clock.now().getTime();
    const res = await run('M42.A03', { expired: true, limit: 200 });
    expect(res.total).toBe(store.c('enrollments').count((x) => x.expiresAt !== null && Date.parse(x.expiresAt) <= now));
  });

  it('expiry: future only, not on revoked', async () => {
    const { enr } = await enrolled();
    await expect(run('M42.A04', { id: enr.id, expiresAt: '2020-01-01T00:00:00Z' })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect((await run('M42.A04', { id: enr.id, expiresAt: '2027-06-01T00:00:00Z' })).expiresAt).toBe('2027-06-01T00:00:00Z');
    expect((await run('M42.A04', { id: enr.id, expiresAt: null })).expiresAt).toBeNull();
    await run('M42.A07', { id: enr.id });
    await expect(run('M42.A04', { id: enr.id, expiresAt: null })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('suspend / resume / revoke state machine', async () => {
    const { enr } = await enrolled();
    expect(await run('M42.A05', { id: enr.id })).toMatchObject({ status: 'suspended' });
    await expect(run('M42.A05', { id: enr.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await run('M42.A06', { id: enr.id })).toMatchObject({ status: 'active' });
    await expect(run('M42.A06', { id: enr.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await run('M42.A07', { id: enr.id })).toMatchObject({ status: 'revoked' });
    await expect(run('M42.A06', { id: enr.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
  });

  it('resume refuses when the expiry already passed', async () => {
    const { enr } = await enrolled();
    await run('M42.A05', { id: enr.id });
    store.c('enrollments').update(enr.id, { expiresAt: '2026-01-01T00:00:00.000Z' });
    await expect(run('M42.A06', { id: enr.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('record completion: only active enrollments, released + published lessons of that course', async () => {
    const { enr, lessons } = await enrolled();
    const first = lessons[0]!;
    store.c('lessons').update(first.id, { releaseAt: '2026-12-25T00:00:00+05:30' });
    expect(isReleased('2026-12-25T00:00:00+05:30', store.clock.now())).toBe(false);
    await expect(run('M42.A08', { enrollmentId: enr.id, lessonId: first.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    store.c('lessons').update(first.id, { releaseAt: '2026-12-01T00:00:00+05:30' });
    expect((await run('M42.A08', { enrollmentId: enr.id, lessonId: first.id })).alreadyCompleted).toBe(false);

    const unpub = lessons[1]!;
    store.c('lessons').update(unpub.id, { status: 'unpublished' });
    await expect(run('M42.A08', { enrollmentId: enr.id, lessonId: unpub.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });

    const foreign = store.c('lessons').find((l) => l.courseId !== enr.courseId)[0]!;
    await expect(run('M42.A08', { enrollmentId: enr.id, lessonId: foreign.id })).rejects.toMatchObject({ code: 'VALIDATION' });

    await run('M42.A05', { id: enr.id });
    await expect(run('M42.A08', { enrollmentId: enr.id, lessonId: lessons[2]!.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await run('M42.A06', { id: enr.id });
    store.c('enrollments').update(enr.id, { expiresAt: '2026-12-10T00:00:00.000Z' });
    await expect(run('M42.A08', { enrollmentId: enr.id, lessonId: lessons[2]!.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('record completion is idempotent and the last lesson completes the enrollment', async () => {
    const { enr, lessons } = await enrolled();
    const total = lessons.length;
    for (const l of lessons.slice(0, -1)) await run('M42.A08', { enrollmentId: enr.id, lessonId: l.id });
    const again = await run('M42.A08', { enrollmentId: enr.id, lessonId: lessons[0]!.id });
    expect(again.alreadyCompleted).toBe(true);
    expect(again.progress.completed).toBe(total - 1);
    const last = await run('M42.A08', { enrollmentId: enr.id, lessonId: lessons[total - 1]!.id });
    expect(last.progress).toMatchObject({ completed: total, total, percent: 100 });
    expect(last.enrollment.status).toBe('completed');
  });

  it('progress = completed / published lessons (unpublished lessons do not count)', async () => {
    const { enr, lessons } = await enrolled();
    await run('M42.A08', { enrollmentId: enr.id, lessonId: lessons[0]!.id });
    const p = await run('M42.A09', { enrollmentId: enr.id });
    expect(p).toMatchObject({ completed: 1, total: lessons.length, nextLessonId: lessons[1]!.id });
    expect(p.percent).toBe(Math.round((1 / lessons.length) * 1000) / 10);
    store.c('lessons').update(lessons[1]!.id, { status: 'unpublished' });
    const p2 = await run('M42.A09', { enrollmentId: enr.id });
    expect(p2.total).toBe(lessons.length - 1);
  });

  it('certificate: only at 100% and only once', async () => {
    const { enr, lessons } = await enrolled();
    await expect(run('M42.A10', { id: enr.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    for (const l of lessons) await run('M42.A08', { enrollmentId: enr.id, lessonId: l.id });
    const cert = await run('M42.A10', { id: enr.id });
    expect(cert).toMatchObject({ status: 'completed', certificateIssuedAt: store.clock.now().toISOString() });
    await expect(run('M42.A10', { id: enr.id })).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});
