/** Reference module tests: every module file has a test file covering its guards, derived filters and custom logic. */
import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';
import mod from './m06-tasks.ts';

let store: Store;
let ctx: HandlerContext<Store>;
beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any

describe('M06 Tasks', () => {
  it('has the 10 catalog actions with exact names', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Create task', 'Get task details', 'Search tasks', 'Update task description', 'Assign task owner',
      'Set task due date', 'Set task priority', 'Mark task complete', 'Reopen task', 'Cancel task',
    ]);
  });

  it('risk tags follow D-12', () => {
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M06.A02': 'read', 'M06.A03': 'read', 'M06.A01': 'write', 'M06.A10': 'destructive' });
  });

  it('create validates relatedEntity and refuses deactivated owners', async () => {
    const lead = store.c('leads').all()[0]!;
    const t = await run('M06.A01', { title: 'Call back', relatedEntity: { entity: 'leads', id: lead.id } });
    expect(t.relatedEntity).toEqual({ entity: 'leads', id: lead.id });
    await expect(run('M06.A01', { title: 'x', relatedEntity: { entity: 'leads', id: 'led_9999' } })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const off = store.c('users').find((u) => u.status === 'deactivated')[0]!;
    await expect(run('M06.A01', { title: 'x', ownerId: off.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('search: relatedEntityIds and overdue derived filters', async () => {
    const lead = store.c('leads').all()[1]!;
    const t = await run('M06.A01', { title: 'Follow up', relatedEntity: { entity: 'leads', id: lead.id } });
    const byRel = await run('M06.A03', { relatedEntityIds: [lead.id] });
    expect(byRel.items.map((x: { id: string }) => x.id)).toContain(t.id);

    const overdue = await run('M06.A03', { overdue: true, limit: 200 });
    const now = store.clock.now().getTime();
    expect(overdue.total).toBe(store.c('tasks').count((x) => x.status === 'open' && !!x.dueAt && Date.parse(x.dueAt) < now));
  });

  it('assign / due date only on open tasks', async () => {
    const done = store.c('tasks').find((x) => x.status === 'completed')[0]!;
    await expect(run('M06.A05', { id: done.id, ownerId: 'usr_0004' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M06.A06', { id: done.id, dueAt: '2026-12-20T10:00:00+05:30' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('complete → reopen → cancel lifecycle', async () => {
    const open = store.c('tasks').find((x) => x.status === 'open')[0]!;
    expect(await run('M06.A08', { id: open.id })).toMatchObject({ status: 'completed', completedAt: store.clock.now().toISOString() });
    await expect(run('M06.A10', { id: open.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    expect(await run('M06.A09', { id: open.id })).toMatchObject({ status: 'open', completedAt: null });
    expect(await run('M06.A10', { id: open.id })).toMatchObject({ status: 'cancelled' });
  });
});
