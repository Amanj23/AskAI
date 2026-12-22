import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';
import mod from './m08-tags.ts';

let store: Store;
let ctx: HandlerContext<Store>;
beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any

describe('M08 Tags', () => {
  it('has the 10 catalog actions with exact names and D-12 risk tags', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Create tag', 'List tags', 'Rename tag', 'Set tag color', 'Delete unused tag',
      'Apply tag to record', 'Remove tag from record', 'List records with tag', 'Merge tags', 'View tag usage counts',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({
      'M08.A02': 'read', 'M08.A08': 'read', 'M08.A10': 'read', 'M08.A01': 'write', 'M08.A06': 'write',
      'M08.A05': 'destructive', 'M08.A07': 'destructive', 'M08.A09': 'destructive',
    });
  });

  it('create / rename: names unique ignoring case; colour must be hex', async () => {
    await expect(run('M08.A01', { name: 'vip' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M08.A01', { name: 'Fresh', color: 'red' })).rejects.toThrow();
    const t = await run('M08.A01', { name: 'Fresh', color: '#AA00FF' });
    expect(t).toMatchObject({ name: 'Fresh', color: '#AA00FF' });
    await expect(run('M08.A03', { id: t.id, name: 'VIP' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await run('M08.A03', { id: t.id, name: 'Fresher' })).toMatchObject({ name: 'Fresher' });
    expect(await run('M08.A04', { id: t.id, color: '#00FF00' })).toMatchObject({ color: '#00ff00' });
    await expect(run('M08.A04', { id: t.id, color: '00ff00' })).rejects.toThrow();
  });

  it('apply: record must exist and be live; duplicates refused; remove works once', async () => {
    const tag = store.c('tags').all()[0]!;
    const ct = store.c('contacts').find((c) => !c.archived && store.c('tagAssignments').count((a) => a.recordId === c.id && a.tagId === tag.id) === 0)[0]!;
    const a = await run('M08.A06', { tagId: tag.id, entity: 'contacts', recordId: ct.id });
    expect(a).toMatchObject({ tagId: tag.id, entity: 'contacts', recordId: ct.id });
    await expect(run('M08.A06', { tagId: tag.id, entity: 'contacts', recordId: ct.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M08.A06', { tagId: tag.id, entity: 'contacts', recordId: 'con_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(run('M08.A06', { tagId: 'tag_9999', entity: 'contacts', recordId: ct.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(run('M08.A06', { tagId: tag.id, entity: 'outbox', recordId: ct.id })).rejects.toMatchObject({ code: 'VALIDATION' });
    const arch = store.c('contacts').find((c) => c.archived)[0]!;
    await expect(run('M08.A06', { tagId: tag.id, entity: 'contacts', recordId: arch.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(await run('M08.A07', { tagId: tag.id, entity: 'contacts', recordId: ct.id })).toMatchObject({ removed: true, assignmentId: a.id });
    await expect(run('M08.A07', { tagId: tag.id, entity: 'contacts', recordId: ct.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('apply: a retry with the same idempotency key returns the first assignment instead of CONFLICT', async () => {
    const tag = store.c('tags').all()[0]!;
    const ct = store.c('contacts').find((c) => !c.archived && store.c('tagAssignments').count((a) => a.recordId === c.id && a.tagId === tag.id) === 0)[0]!;
    ctx = { ...ctx, idempotencyKey: 'turn1:s2:con' };
    const a = await run('M08.A06', { tagId: tag.id, entity: 'contacts', recordId: ct.id });
    const n = store.c('tagAssignments').count();
    expect(await run('M08.A06', { tagId: tag.id, entity: 'contacts', recordId: ct.id })).toEqual(a);
    expect(store.c('tagAssignments').count()).toBe(n);
    ctx = { ...ctx, idempotencyKey: 'turn2:s1:con' }; // a different request still sees the duplicate
    await expect(run('M08.A06', { tagId: tag.id, entity: 'contacts', recordId: ct.id })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('applied tags are visible to M01 search (tagIds) and List records with tag', async () => {
    const tag = await run('M08.A01', { name: 'Brand new' });
    const ct = store.c('contacts').find((c) => !c.archived)[0]!;
    const co = store.c('companies').find((c) => !c.archived)[0]!;
    await run('M08.A06', { tagId: tag.id, entity: 'contacts', recordId: ct.id });
    await run('M08.A06', { tagId: tag.id, entity: 'companies', recordId: co.id });
    const all = await run('M08.A08', { tagId: tag.id });
    expect(all.items.map((i: { recordId: string }) => i.recordId).sort()).toEqual([co.id, ct.id].sort());
    expect(all.items.find((i: { recordId: string }) => i.recordId === ct.id).record.id).toBe(ct.id);
    const onlyContacts = await run('M08.A08', { tagId: tag.id, entity: 'contacts' });
    expect(onlyContacts.total).toBe(1);
    store.c('contacts').update(ct.id, { archived: true });
    expect((await run('M08.A08', { tagId: tag.id })).total).toBe(1);
    expect((await run('M08.A08', { tagId: tag.id, includeArchived: true })).total).toBe(2);
  });

  it('delete unused: refuses a tag in use (with count), deletes an unused one', async () => {
    const used = store.c('tagAssignments').all()[0]!;
    await expect(run('M08.A05', { id: used.tagId })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const t = await run('M08.A01', { name: 'Temp' });
    expect(await run('M08.A05', { id: t.id })).toMatchObject({ deleted: true, id: t.id });
    expect(store.c('tags').get(t.id)).toBeUndefined();
  });

  it('merge moves assignments to the winner without double-tagging, then deletes the loser tag', async () => {
    const [w, l] = store.c('tags').all();
    const recs = store.c('contacts').find((c) => !c.archived).slice(0, 3);
    const ensure = (tagId: string, recordId: string): void => {
      if (store.c('tagAssignments').count((a) => a.tagId === tagId && a.recordId === recordId) === 0) store.c('tagAssignments').insert({ tagId, entity: 'contacts', recordId });
    };
    ensure(w!.id, recs[0]!.id); ensure(l!.id, recs[0]!.id); // both tags on the same record
    ensure(l!.id, recs[1]!.id); ensure(l!.id, recs[2]!.id);
    const loserCount = store.c('tagAssignments').count((a) => a.tagId === l!.id);
    const res = await run('M08.A09', { winnerId: w!.id, loserId: l!.id });
    expect(res.moved + res.duplicatesDropped).toBe(loserCount);
    expect(res.duplicatesDropped).toBeGreaterThanOrEqual(1);
    expect(store.c('tagAssignments').count((a) => a.tagId === l!.id)).toBe(0);
    expect(store.c('tags').get(l!.id)).toBeUndefined();
    for (const r of recs) expect(store.c('tagAssignments').count((a) => a.tagId === w!.id && a.recordId === r.id)).toBe(1);
    await expect(run('M08.A09', { winnerId: w!.id, loserId: w!.id })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M08.A09', { winnerId: w!.id, loserId: l!.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('usage counts: sorted, per-entity breakdown, unusedOnly', async () => {
    const empty = await run('M08.A01', { name: 'Nobody uses me' });
    const r = await run('M08.A10', {});
    expect(r.total).toBe(store.c('tags').count());
    const totals = r.items.map((i: { total: number }) => i.total);
    expect(totals).toEqual([...totals].sort((a, b) => b - a));
    const top = r.items[0];
    expect(top.total).toBe(store.c('tagAssignments').count((a) => a.tagId === top.tagId));
    expect(Object.values(top.byEntity as Record<string, number>).reduce((s, n) => s + n, 0)).toBe(top.total);
    const unused = await run('M08.A10', { unusedOnly: true });
    expect(unused.items.map((i: { tagId: string }) => i.tagId)).toContain(empty.id);
    expect(unused.items.every((i: { total: number }) => i.total === 0)).toBe(true);
    expect((await run('M08.A10', { tagId: empty.id })).items).toHaveLength(1);
  });
});
