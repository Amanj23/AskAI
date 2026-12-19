import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';
import mod from './m05-pipelines.ts';

let store: Store;
let ctx: HandlerContext<Store>;
beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any

const stageNames = (p: { stages: { name: string; order: number }[] }): string[] => [...p.stages].sort((a, b) => a.order - b.order).map((s) => s.name);

describe('M05 Pipelines', () => {
  it('has the 10 catalog actions with exact names and D-12 risk tags', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Create pipeline', 'Get pipeline configuration', 'List pipelines', 'Rename pipeline', 'Archive pipeline',
      'Add pipeline stage', 'Rename pipeline stage', 'Reorder pipeline stages', 'Remove empty pipeline stage', 'Set stage win probability',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M05.A02': 'read', 'M05.A03': 'read', 'M05.A05': 'destructive', 'M05.A09': 'destructive', 'M05.A06': 'write' });
  });

  it('create builds ordered stages with a probability ramp and unique ids; rejects duplicates', async () => {
    const p = await run('M05.A01', { name: 'Renewals', stages: [{ name: 'Due' }, { name: 'Quoted' }, { name: 'Renewed', winProbability: 100 }] });
    expect(p.stages.map((s: { order: number }) => s.order)).toEqual([0, 1, 2]);
    expect(p.stages.map((s: { winProbability: number }) => s.winProbability)).toEqual([0, 45, 100]);
    expect(new Set(p.stages.map((s: { id: string }) => s.id)).size).toBe(3);
    await expect(run('M05.A01', { name: 'renewals', stages: [{ name: 'A' }] })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M05.A01', { name: 'Other', stages: [{ name: 'A' }, { name: 'a' }] })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(act('M05.A01').input.parseAsync({ name: 'X', stages: [] })).rejects.toThrow();
  });

  it('rename pipeline: unique among active pipelines', async () => {
    await expect(run('M05.A04', { id: 'pip_0002', name: 'sales pipeline' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await run('M05.A04', { id: 'pip_0002', name: 'Alliances' })).toMatchObject({ name: 'Alliances' });
  });

  it('archive refuses while open opportunities exist, then archives and blocks edits', async () => {
    await expect(run('M05.A05', { id: 'pip_0001' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    for (const o of store.c('opportunities').find((x) => x.pipelineId === 'pip_0002' && x.status === 'open')) store.c('opportunities').update(o.id, { status: 'lost', lostReason: 'x', closedAt: store.clock.now().toISOString() });
    expect(await run('M05.A05', { id: 'pip_0002' })).toMatchObject({ archived: true });
    await expect(run('M05.A05', { id: 'pip_0002' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M05.A06', { id: 'pip_0002', name: 'New' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const listed = await run('M05.A03', {});
    expect(listed.items.map((p: { id: string }) => p.id)).not.toContain('pip_0002');
  });

  it('add stage: position, unique name, ids stay unique', async () => {
    const p1 = await run('M05.A06', { id: 'pip_0002', name: 'Pilot', position: 1, winProbability: 25 });
    expect(stageNames(p1)).toEqual(['Intro', 'Pilot', 'Evaluation', 'Contract', 'Onboarding']);
    expect(p1.stages.map((s: { order: number }) => s.order).sort()).toEqual([0, 1, 2, 3, 4]);
    await expect(run('M05.A06', { id: 'pip_0002', name: 'pilot' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M05.A06', { id: 'pip_0002', name: 'Far', position: 9 })).rejects.toMatchObject({ code: 'VALIDATION' });
    const newId = p1.stages.find((s: { name: string }) => s.name === 'Pilot').id;
    expect(new Set(p1.stages.map((s: { id: string }) => s.id)).size).toBe(5);
    // after removing the newest stage and adding another, ids are still unique (a freed id may be reused: only empty stages can be removed)
    await run('M05.A09', { id: 'pip_0002', stageId: newId });
    const p2 = await run('M05.A06', { id: 'pip_0002', name: 'Another' });
    expect(new Set(p2.stages.map((s: { id: string }) => s.id)).size).toBe(p2.stages.length);
  });

  it('rename stage and set win probability validate the stage id and range', async () => {
    await expect(run('M05.A07', { id: 'pip_0001', stageId: 'stg_nope', name: 'X' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(run('M05.A07', { id: 'pip_0001', stageId: 'stg_sales_1', name: 'contacted' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(stageNames(await run('M05.A07', { id: 'pip_0001', stageId: 'stg_sales_1', name: 'Fresh' }))[0]).toBe('Fresh');
    await expect(run('M05.A10', { id: 'pip_0001', stageId: 'stg_sales_1', winProbability: 101 })).rejects.toThrow();
    await expect(run('M05.A10', { id: 'pip_0001', stageId: 'stg_nope', winProbability: 5 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const p = await run('M05.A10', { id: 'pip_0001', stageId: 'stg_sales_3', winProbability: 55 });
    expect(p.stages.find((s: { id: string }) => s.id === 'stg_sales_3').winProbability).toBe(55);
  });

  it('reorder requires every stage exactly once', async () => {
    await expect(run('M05.A08', { id: 'pip_0002', stageIds: ['stg_partn_1', 'stg_partn_2'] })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M05.A08', { id: 'pip_0002', stageIds: ['stg_partn_1', 'stg_partn_1', 'stg_partn_3', 'stg_partn_4'] })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M05.A08', { id: 'pip_0002', stageIds: ['stg_partn_1', 'stg_partn_2', 'stg_partn_3', 'stg_x'] })).rejects.toMatchObject({ code: 'VALIDATION' });
    const p = await run('M05.A08', { id: 'pip_0002', stageIds: ['stg_partn_4', 'stg_partn_3', 'stg_partn_2', 'stg_partn_1'] });
    expect(stageNames(p)).toEqual(['Onboarding', 'Contract', 'Evaluation', 'Intro']);
  });

  it('remove stage only when empty (any opportunity status) and not the last stage', async () => {
    const used = store.c('opportunities').all()[0]!;
    await expect(run('M05.A09', { id: used.pipelineId, stageId: used.stageId })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const before = store.audit.length;
    const empty = store.c('pipelines').require('pip_0002').stages.find((s) => store.c('opportunities').count((o) => o.stageId === s.id) === 0);
    if (empty) {
      const p = await run('M05.A09', { id: 'pip_0002', stageId: empty.id });
      expect(p.stages.map((s: { order: number }) => s.order)).toEqual(p.stages.map((_: unknown, i: number) => i));
      expect(p.stages.find((s: { id: string }) => s.id === empty.id)).toBeUndefined();
    } else {
      expect(store.audit.length).toBe(before);
    }
    const solo = await run('M05.A01', { name: 'Solo', stages: [{ name: 'Only' }] });
    await expect(run('M05.A09', { id: solo.id, stageId: solo.stages[0].id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });
});
