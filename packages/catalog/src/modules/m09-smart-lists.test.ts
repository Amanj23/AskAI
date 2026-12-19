import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';
import { resolveSymbolicDate } from '@askai/core';
import mod from './m09-smart-lists.ts';

let store: Store;
let ctx: HandlerContext<Store>;
beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any

const list = (id: string): { id: string; name: string; entity: string; filters: { field: string; op: string; value?: unknown }[] } => store.c('smartLists').require(id);

describe('M09 Smart Lists', () => {
  it('has the 10 catalog actions with exact names and D-12 risk tags', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Create smart list', 'Get smart list definition', 'List smart lists', 'Rename smart list', 'Update filter rules',
      'Preview matching records', 'Count matching records', 'Export matching records', 'Duplicate smart list', 'Delete smart list',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M09.A02': 'read', 'M09.A03': 'read', 'M09.A06': 'read', 'M09.A07': 'read', 'M09.A08': 'read', 'M09.A01': 'write', 'M09.A09': 'write', 'M09.A10': 'destructive' });
  });

  it('create validates entity, field names and unique name per entity', async () => {
    const ok = await run('M09.A01', { name: 'Big Leads', entity: 'leads', filters: [{ field: 'score', op: 'gte', value: 90 }] });
    expect(ok).toMatchObject({ name: 'Big Leads', entity: 'leads' });
    await expect(run('M09.A01', { name: 'big leads', entity: 'leads', filters: [{ field: 'score', op: 'gte', value: 1 }] })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M09.A01', { name: 'X', entity: 'leads', filters: [{ field: 'nonsense', op: 'eq', value: 1 }] })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M09.A01', { name: 'X', entity: 'nonsense', filters: [{ field: 'a', op: 'eq' }] })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M09.A01', { name: 'X', entity: 'leads', filters: [] })).rejects.toThrow();
    // nested path on contacts is accepted
    await run('M09.A01', { name: 'Newsletter 2', entity: 'contacts', filters: [{ field: 'communicationPreferences.email', op: 'eq', value: true }] });
  });

  it('preview / count evaluate stored rules with matchAll against the live entity', async () => {
    const hi = store.c('smartLists').find((s) => s.name === 'High-Score Leads')[0]!;
    const expected = store.c('leads').count((l) => l.score >= 70);
    expect((await run('M09.A07', { id: hi.id })).count).toBe(expected);
    const prev = await run('M09.A06', { id: hi.id, limit: 3 });
    expect(prev).toMatchObject({ total: expected, entity: 'leads' });
    expect(prev.items).toHaveLength(Math.min(3, expected));
    expect(prev.items.every((l: { score: number }) => l.score >= 70)).toBe(true);

    const news = store.c('smartLists').find((s) => s.name === 'Newsletter Subscribers')[0]!;
    expect((await run('M09.A07', { id: news.id })).count).toBe(store.c('contacts').count((c) => c.communicationPreferences.email && !c.archived));
  });

  it('symbolic dates in saved rules resolve at evaluation time, not at save time', async () => {
    const sl = await run('M09.A01', { name: 'Recent leads', entity: 'leads', filters: [{ field: 'createdAt', op: 'gte', value: '@today-30d' }] });
    expect(list(sl.id).filters[0]!.value).toBe('@today-30d');
    const c1 = (await run('M09.A07', { id: sl.id })).count;
    const cutoff = Date.parse(resolveSymbolicDate('@today-30d', store.clock));
    expect(c1).toBe(store.c('leads').count((l) => Date.parse(l.createdAt) >= cutoff));
    expect(c1).toBeGreaterThan(0);
    // moving the injected clock forward changes membership with the same stored rules
    const real = store.clock.now();
    const later = { now: () => new Date(real.getTime() + 60 * 86_400_000), timeZone: store.clock.timeZone };
    const lateCtx = { ...ctx, clock: later };
    const c2 = await act('M09.A07').handler({ id: sl.id }, lateCtx);
    expect(c2.count).toBeLessThan(c1);
    expect(c2.asOf).toBe(later.now().toISOString());
  });

  it('overdue invoices list evaluates a symbolic @today rule on another entity', async () => {
    const od = store.c('smartLists').find((s) => s.name === 'Overdue Invoices')[0]!;
    const n = (await run('M09.A07', { id: od.id })).count;
    const now = store.clock.now().getTime();
    expect(n).toBe(store.c('invoices').count((i) => i.status === 'issued' && i.dueDate !== null && Date.parse(i.dueDate) < now));
  });

  it('rename and update rules: unique name, valid fields; rules replaced wholesale', async () => {
    const [a, b] = store.c('smartLists').find((s) => s.entity === 'leads');
    await expect(run('M09.A04', { id: a!.id, name: b!.name.toUpperCase() })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await run('M09.A04', { id: a!.id, name: 'Renamed' })).toMatchObject({ name: 'Renamed' });
    await expect(run('M09.A05', { id: a!.id, filters: [{ field: 'bogus', op: 'eq', value: 1 }] })).rejects.toMatchObject({ code: 'VALIDATION' });
    const u = await run('M09.A05', { id: a!.id, filters: [{ field: 'status', op: 'eq', value: 'qualified' }] });
    expect(u.filters).toEqual([{ field: 'status', op: 'eq', value: 'qualified' }]);
    expect((await run('M09.A07', { id: a!.id })).count).toBe(store.c('leads').count((l) => l.status === 'qualified'));
  });

  it('export produces csv/json content with header, row cap and truncation flag', async () => {
    const hi = store.c('smartLists').find((s) => s.name === 'High-Score Leads')[0]!;
    const total = store.c('leads').count((l) => l.score >= 70);
    const csv = await run('M09.A08', { id: hi.id });
    expect(csv).toMatchObject({ format: 'csv', rowCount: total, totalMatches: total, truncated: false });
    expect(csv.filename).toMatch(/^high-score-leads-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(csv.content.split('\n')).toHaveLength(total + 1);
    expect(csv.content.split('\n')[0]).toContain('score');
    const capped = await run('M09.A08', { id: hi.id, maxRows: 2 });
    expect(capped).toMatchObject({ rowCount: 2, totalMatches: total, truncated: total > 2 });
    const json = await run('M09.A08', { id: hi.id, format: 'json', maxRows: 2 });
    expect(JSON.parse(json.content)).toHaveLength(2);
  });

  it('duplicate copies rules under a unique name', async () => {
    const src = store.c('smartLists').all()[0]!;
    const copy = await run('M09.A09', { id: src.id });
    expect(copy).toMatchObject({ name: `${src.name} (copy)`, entity: src.entity, filters: src.filters });
    expect(copy.id).not.toBe(src.id);
    await expect(run('M09.A09', { id: src.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await run('M09.A09', { id: src.id, name: 'Custom copy' })).toMatchObject({ name: 'Custom copy' });
  });

  it('delete refuses while an active campaign uses the list; allowed once campaign completed or list unused', async () => {
    const used = store.c('campaigns').find((c) => c.smartListId !== null && c.status !== 'completed')[0]!;
    await expect(run('M09.A10', { id: used.smartListId })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const done = store.c('campaigns').find((c) => c.status === 'completed' && c.smartListId !== null)[0]!;
    expect(await run('M09.A10', { id: done.smartListId })).toMatchObject({ deleted: true });
    expect(store.c('smartLists').get(done.smartListId!)).toBeUndefined();
    const spare = await run('M09.A09', { id: store.c('smartLists').all()[0]!.id, name: 'Spare' });
    expect(await run('M09.A10', { id: spare.id })).toMatchObject({ deleted: true });
    await expect(run('M09.A10', { id: spare.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
