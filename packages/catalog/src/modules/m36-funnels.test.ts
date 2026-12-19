import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';
import mod from '././m36-funnels.ts';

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

const mkPage = (): string => store.c('landingPages').insert({ name: 'P', slug: `p-${store.c('landingPages').count()}`, status: 'draft', sections: [], formId: null, seo: { title: '', description: '', keywords: [] } }).id;
const build = async (n: number): Promise<any> => { // eslint-disable-line @typescript-eslint/no-explicit-any
  const f = await run('M36.A01', { name: `F${store.c('funnels').count()}` });
  let cur = f;
  for (let i = 0; i < n; i += 1) cur = await run('M36.A04', { id: f.id, name: `S${i + 1}` });
  return cur;
};

describe('M36 Funnels', () => {
  it('has the 10 catalog actions with exact names and risk tags', () => {
    expect(nameList()).toEqual(['Create funnel', 'Get funnel definition', 'List funnels', 'Add funnel step', 'Reorder funnel steps', 'Remove funnel step',
      'Link landing page to step', 'Set funnel conversion goal', 'Publish funnel', 'Get funnel conversion metrics']);
    expect(act('M36.A06').risk).toBe('destructive');
    expect(act('M36.A09').risk).toBe('external');
  });

  it('add inserts at a position and renumbers; reorder demands a permutation', async () => {
    const f = await build(3);
    expect(f.steps.map((s: { order: number }) => s.order)).toEqual([0, 1, 2]);
    const f2 = await run('M36.A04', { id: f.id, name: 'First', position: 0 });
    expect(f2.steps.map((s: { name: string }) => s.name)).toEqual(['First', 'S1', 'S2', 'S3']);
    await expect(run('M36.A04', { id: f.id, name: 'X', position: 9 })).rejects.toMatchObject({ code: 'VALIDATION' });
    const ids = f2.steps.map((s: { id: string }) => s.id);
    const re = await run('M36.A05', { id: f.id, stepIds: [...ids].reverse() });
    expect(re.steps.map((s: { id: string; order: number }) => [s.id, s.order])).toEqual([...ids].reverse().map((id: string, i: number) => [id, i]));
    await expect(run('M36.A05', { id: f.id, stepIds: ids.slice(1) })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M36.A05', { id: f.id, stepIds: [...ids.slice(1), 'stp_zzz'] })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M36.A05', { id: f.id, stepIds: [ids[0], ids[0], ids[1], ids[2]] })).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('remove renumbers and refuses the goal step; goal step must exist', async () => {
    const f = await build(3);
    const [a, b, c] = f.steps.map((s: { id: string }) => s.id);
    await expect(run('M36.A08', { id: f.id, type: 'purchase', stepId: 'nope' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await run('M36.A08', { id: f.id, type: 'purchase', stepId: c });
    await expect(run('M36.A06', { id: f.id, stepId: c })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const r = await run('M36.A06', { id: f.id, stepId: a });
    expect(r.steps.map((s: { id: string; order: number }) => [s.id, s.order])).toEqual([[b, 0], [c, 1]]);
    await expect(run('M36.A06', { id: f.id, stepId: a })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('publish needs steps all linked to existing landing pages; then structure is frozen', async () => {
    const empty = await run('M36.A01', { name: 'Empty' });
    await expect(run('M36.A09', { id: empty.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const f = await build(2);
    await expect(run('M36.A09', { id: f.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M36.A07', { id: f.id, stepId: f.steps[0].id, landingPageId: 'lpg_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await run('M36.A07', { id: f.id, stepId: f.steps[0].id, landingPageId: mkPage() });
    await expect(run('M36.A09', { id: f.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await run('M36.A07', { id: f.id, stepId: f.steps[1].id, landingPageId: mkPage() });
    expect((await run('M36.A09', { id: f.id })).status).toBe('published');
    await expect(run('M36.A04', { id: f.id, name: 'late' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M36.A09', { id: f.id })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('metrics: step rates, drop-off and overall rate', async () => {
    const f = await build(3);
    const steps = [{ visits: 1000, conversions: 500 }, { visits: 500, conversions: 200 }, { visits: 200, conversions: 50 }];
    store.c('funnels').update(f.id, { steps: f.steps.map((s: object, i: number) => ({ ...s, ...steps[i] })), goal: { type: 'purchase', stepId: f.steps[2].id } });
    const m = await run('M36.A10', { id: f.id });
    expect(m.steps.map((s: { conversionRate: number; dropOffFromPrevious: number | null }) => [s.conversionRate, s.dropOffFromPrevious])).toEqual([[0.5, null], [0.4, 0.5], [0.25, 0.6]]);
    expect(m).toMatchObject({ totalVisits: 1000, overallConversionRate: 0.05 });
    expect(await run('M36.A10', { id: (await run('M36.A01', { name: 'Blank' })).id })).toMatchObject({ steps: [], totalVisits: 0, overallConversionRate: 0 });
  });
});
