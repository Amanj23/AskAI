import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';

let store: Store;
let ctx: HandlerContext<Store>;
beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});
import mod from './m44-memberships.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any

const course = () => store.c('courses').all()[0]!;
const community = () => store.c('communities').all()[0]!;
const plain = (): string => store.c('contacts').all().find((c) => !store.c('memberships').find((m) => m.contactId === c.id).length)!.id;

async function plan(entitlements: { type: string; refId: string }[]): Promise<{ id: string }> {
  return run('M44.A01', { name: `Plan ${store.c('membershipPlans').count()}`, entitlements });
}

describe('M44 Memberships', () => {
  it('has the 10 catalog actions with exact names and risk tags', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Create membership plan', 'Get membership plan', 'List membership plans', 'Update plan description', 'Add plan entitlement',
      'Remove plan entitlement', 'Grant membership to contact', 'Set membership expiry', 'Revoke membership', 'Check member access',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M44.A10': 'read', 'M44.A09': 'destructive', 'M44.A06': 'destructive', 'M44.A07': 'write' });
  });

  it('create plan: unique name, entitlements must reference real records, deduped', async () => {
    const p = await run('M44.A01', { name: 'Gold', entitlements: [{ type: 'course', refId: course().id }, { type: 'course', refId: course().id }] });
    expect(p.entitlements).toHaveLength(1);
    await expect(run('M44.A01', { name: 'gold' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M44.A01', { name: 'Bad', entitlements: [{ type: 'community', refId: course().id }] })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('list plans: includesRefId derived filter', async () => {
    const res = await run('M44.A03', { includesRefId: course().id });
    expect(res.total).toBe(store.c('membershipPlans').count((p) => p.entitlements.some((e) => e.refId === course().id)));
    expect(res.total).toBeGreaterThan(0);
  });

  it('add / remove entitlement', async () => {
    const p = await plan([]);
    expect((await run('M44.A05', { id: p.id, type: 'course', refId: course().id })).entitlements).toHaveLength(1);
    await expect(run('M44.A05', { id: p.id, type: 'course', refId: course().id })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M44.A05', { id: p.id, type: 'community', refId: 'com_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await run('M44.A06', { id: p.id, type: 'course', refId: course().id })).entitlements).toHaveLength(0);
    await expect(run('M44.A06', { id: p.id, type: 'course', refId: course().id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('grant: no duplicate active membership of a plan, expiry validated', async () => {
    const p = await plan([{ type: 'course', refId: course().id }]);
    const contactId = plain();
    const m = await run('M44.A07', { planId: p.id, contactId });
    expect(m).toMatchObject({ status: 'active', startsAt: store.clock.now().toISOString(), expiresAt: null });
    await expect(run('M44.A07', { planId: p.id, contactId })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M44.A07', { planId: p.id, contactId: plain(), expiresAt: '2020-01-01T00:00:00Z' })).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('set expiry: past expires, future extends an expired membership, revoked is frozen', async () => {
    const p = await plan([]);
    const m = await run('M44.A07', { planId: p.id, contactId: plain() });
    store.c('memberships').update(m.id, { startsAt: '2026-12-01T00:00:00Z' });
    await expect(run('M44.A08', { id: m.id, expiresAt: '2026-11-01T00:00:00Z' })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(await run('M44.A08', { id: m.id, expiresAt: '2026-12-17T09:00:00+05:30' })).toMatchObject({ status: 'expired' });
    expect(await run('M44.A08', { id: m.id, expiresAt: '2027-12-17T09:00:00+05:30' })).toMatchObject({ status: 'active' });
    expect(await run('M44.A08', { id: m.id, expiresAt: null })).toMatchObject({ status: 'active', expiresAt: null });
    await run('M44.A09', { id: m.id });
    await expect(run('M44.A08', { id: m.id, expiresAt: null })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M44.A09', { id: m.id })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('check access: allowed with active membership; reasons otherwise', async () => {
    const p = await plan([{ type: 'course', refId: course().id }, { type: 'community', refId: community().id }]);
    const contactId = plain();
    const check = (type = 'course', refId = course().id) => run('M44.A10', { contactId, type, refId });
    expect(await check()).toMatchObject({ allowed: false, reason: 'no_membership' });
    const m = await run('M44.A07', { planId: p.id, contactId });
    expect(await check()).toMatchObject({ allowed: true, reason: 'active_membership', membershipId: m.id, planId: p.id });
    expect(await check('community', community().id)).toMatchObject({ allowed: true });
    const other = store.c('courses').all()[1]!;
    expect(await check('course', other.id)).toMatchObject({ allowed: false, reason: 'no_entitlement' });

    store.c('memberships').update(m.id, { startsAt: '2027-01-01T00:00:00Z' });
    expect(await check()).toMatchObject({ allowed: false, reason: 'membership_not_started' });
    store.c('memberships').update(m.id, { startsAt: '2026-01-01T00:00:00Z', expiresAt: '2026-12-16T00:00:00Z' });
    expect(await check()).toMatchObject({ allowed: false, reason: 'membership_expired' });
    store.c('memberships').update(m.id, { expiresAt: null, status: 'revoked' });
    expect(await check()).toMatchObject({ allowed: false, reason: 'membership_revoked' });
  });

  it('check access: access follows plan entitlement changes, and another valid membership wins', async () => {
    const contactId = plain();
    const p1 = await plan([]);
    const p2 = await plan([{ type: 'course', refId: course().id }]);
    const m1 = await run('M44.A07', { planId: p1.id, contactId });
    const args = { contactId, type: 'course', refId: course().id };
    expect(await run('M44.A10', args)).toMatchObject({ allowed: false, reason: 'no_entitlement' });
    await run('M44.A05', { id: p1.id, type: 'course', refId: course().id });
    expect(await run('M44.A10', args)).toMatchObject({ allowed: true });
    await run('M44.A09', { id: m1.id });
    expect(await run('M44.A10', args)).toMatchObject({ allowed: false, reason: 'membership_revoked' });
    await run('M44.A07', { planId: p2.id, contactId });
    expect(await run('M44.A10', args)).toMatchObject({ allowed: true, planId: p2.id });
  });
});
