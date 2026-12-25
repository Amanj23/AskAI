import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';
import mod from './m04-opportunities.ts';

let store: Store;
let ctx: HandlerContext<Store>;
beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any

describe('M04 Opportunities', () => {
  it('closing a deal offers the deal search, so a plan can find the deal first', () => {
    expect(act('M04.A08').needs).toEqual(['M04.A03']);
    expect(act('M04.A09').needs).toEqual(['M04.A03']);
  });

  it('has the 10 catalog actions with exact names and D-12 risk tags', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Create opportunity', 'Get opportunity details', 'Search opportunities', 'Update opportunity value', 'Move opportunity to stage',
      'Assign opportunity owner', 'Set expected close date', 'Mark opportunity won', 'Mark opportunity lost', 'Reopen closed opportunity',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M04.A02': 'read', 'M04.A03': 'read', 'M04.A01': 'write', 'M04.A08': 'write' });
  });

  it('create validates stage-in-pipeline, owner, contact and money', async () => {
    const ct = store.c('contacts').find((c) => !c.archived)[0]!;
    const base = { name: 'Big deal', contactId: ct.id, pipelineId: 'pip_0001', stageId: 'stg_sales_2', valueMinor: 500000 };
    const o = await run('M04.A01', { ...base, currency: 'inr' });
    expect(o).toMatchObject({ status: 'open', valueMinor: 500000, currency: 'INR', leadId: null, closedAt: null });
    await expect(run('M04.A01', { ...base, stageId: 'stg_partn_1' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M04.A01', { ...base, ownerId: 'usr_0008' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M04.A01', { ...base, contactId: 'con_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(run('M04.A01', { ...base, pipelineId: 'pip_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(act('M04.A01').input.parseAsync({ ...base, valueMinor: 10.5 })).rejects.toThrow();
    await expect(act('M04.A01').input.parseAsync({ ...base, valueMinor: -1 })).rejects.toThrow();
  });

  it('search filters: status, pipeline, value range, close window', async () => {
    const open = await run('M04.A03', { status: 'open', limit: 200 });
    expect(open.total).toBe(store.c('opportunities').count((o) => o.status === 'open'));
    const range = await run('M04.A03', { minValueMinor: 1_000_000, maxValueMinor: 5_000_000, limit: 200 });
    expect(range.items.every((o: { valueMinor: number }) => o.valueMinor >= 1_000_000 && o.valueMinor <= 5_000_000)).toBe(true);
    const p2 = await run('M04.A03', { pipelineId: 'pip_0002', limit: 200 });
    expect(p2.total).toBe(store.c('opportunities').count((o) => o.pipelineId === 'pip_0002'));
    const closing = await run('M04.A03', { closeFrom: '2026-12-01T00:00:00.000Z', closeTo: '2027-01-31T23:59:59.000Z', limit: 200 });
    expect(closing.items.every((o: { expectedCloseDate: string }) => o.expectedCloseDate >= '2026-12-01' && o.expectedCloseDate <= '2027-01-31T23:59:59.000Z')).toBe(true);
  });

  it('value and close date only change on open deals', async () => {
    const open = store.c('opportunities').find((o) => o.status === 'open')[0]!;
    expect(await run('M04.A04', { id: open.id, valueMinor: 123456 })).toMatchObject({ valueMinor: 123456 });
    expect(await run('M04.A07', { id: open.id, expectedCloseDate: '2027-02-01T00:00:00.000Z' })).toMatchObject({ expectedCloseDate: '2027-02-01T00:00:00.000Z' });
    expect(await run('M04.A07', { id: open.id, expectedCloseDate: null })).toMatchObject({ expectedCloseDate: null });
    const closed = store.c('opportunities').find((o) => o.status !== 'open')[0]!;
    await expect(run('M04.A04', { id: closed.id, valueMinor: 1 })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M04.A07', { id: closed.id, expectedCloseDate: null })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M04.A05', { id: closed.id, stageId: 'stg_sales_1' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('move to stage: must belong to the pipeline, no no-op, optional pipeline switch', async () => {
    const o = store.c('opportunities').find((x) => x.status === 'open' && x.pipelineId === 'pip_0001')[0]!;
    const other = o.stageId === 'stg_sales_5' ? 'stg_sales_4' : 'stg_sales_5';
    await expect(run('M04.A05', { id: o.id, stageId: 'stg_partn_1' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M04.A05', { id: o.id, stageId: o.stageId })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await run('M04.A05', { id: o.id, stageId: other })).toMatchObject({ stageId: other, pipelineId: 'pip_0001' });
    expect(await run('M04.A05', { id: o.id, stageId: 'stg_partn_2', pipelineId: 'pip_0002' })).toMatchObject({ stageId: 'stg_partn_2', pipelineId: 'pip_0002' });
  });

  it('assign owner needs an active user', async () => {
    const o = store.c('opportunities').all()[0]!;
    await expect(run('M04.A06', { id: o.id, ownerId: 'usr_0008' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(await run('M04.A06', { id: o.id, ownerId: 'usr_0006' })).toMatchObject({ ownerId: 'usr_0006' });
  });

  it('won / lost / reopen lifecycle stamps and clears close fields', async () => {
    const o = store.c('opportunities').find((x) => x.status === 'open')[0]!;
    const now = store.clock.now().toISOString();
    expect(await run('M04.A08', { id: o.id })).toMatchObject({ status: 'won', closedAt: now, lostReason: null });
    await expect(run('M04.A09', { id: o.id, reason: 'price' })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    await expect(run('M04.A08', { id: o.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await run('M04.A10', { id: o.id })).toMatchObject({ status: 'open', closedAt: null });
    await expect(run('M04.A10', { id: o.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M04.A09', { id: o.id })).rejects.toThrow();
    expect(await run('M04.A09', { id: o.id, reason: 'Chose competitor' })).toMatchObject({ status: 'lost', lostReason: 'Chose competitor', closedAt: now });
    expect(await run('M04.A10', { id: o.id })).toMatchObject({ status: 'open', lostReason: null, closedAt: null });
  });

  it('takes a stage by name as well as by id, within the pipeline (D-59)', async () => {
    const ct = store.c('contacts').find((c) => !c.archived)[0]!;
    const o = await run('M04.A01', { name: 'By name', contactId: ct.id, pipelineId: 'pip_0001', stageId: 'proposal', valueMinor: 100 });
    expect(o.stageId).toBe('stg_sales_4');
    const moved = await run('M04.A05', { id: o.id, stageId: 'Negotiation' });
    expect(moved.stageId).toBe('stg_sales_5');
    await expect(run('M04.A05', { id: o.id, stageId: 'negotiation' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M04.A05', { id: o.id, stageId: 'Contract' })).rejects.toMatchObject({ code: 'VALIDATION', message: expect.stringContaining('Proposal') });
  });
});
