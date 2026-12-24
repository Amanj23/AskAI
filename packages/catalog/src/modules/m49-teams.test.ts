import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';
import { CATALOG_CONFIG } from '../config.ts';

let store: Store;
let ctx: HandlerContext<Store>;
beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});
import mod from './m49-teams.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any

const active = (n = 3) => store.c('users').find((u) => u.status === 'active').slice(0, n);

describe('M49 Teams', () => {
  it('has the 10 catalog actions with exact names and risk tags', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Create team', 'Get team details', 'List teams', 'Rename team', 'Add team member',
      'Remove team member', 'Assign team manager', 'Set team assignment strategy', 'Get team workload', 'Archive team',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M49.A03': 'read', 'M49.A09': 'read', 'M49.A06': 'destructive', 'M49.A10': 'destructive', 'M49.A05': 'write' });
  });

  it('create: manager must be a member, members active, unique name', async () => {
    const [a, b, c] = active();
    const off = store.c('users').find((u) => u.status === 'deactivated')[0]!;
    await expect(run('M49.A01', { name: 'Ops', memberIds: [a!.id], managerId: b!.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M49.A01', { name: 'Ops', memberIds: [off.id] })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const t = await run('M49.A01', { name: 'Ops', memberIds: [a!.id, b!.id, a!.id], managerId: b!.id, assignmentStrategy: 'least_busy' });
    expect(t).toMatchObject({ memberIds: [a!.id, b!.id], managerId: b!.id, assignmentStrategy: 'least_busy', archived: false });
    await expect(run('M49.A01', { name: 'ops' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(c).toBeDefined();
  });

  it('list teams: case-insensitive name contains; archived hidden', async () => {
    const res = await run('M49.A03', { name: 'SAL' });
    expect(res.items.map((t: { name: string }) => t.name)).toEqual(['Sales']);
    await run('M49.A10', { id: res.items[0].id });
    expect((await run('M49.A03', { name: 'sal' })).total).toBe(0);
    expect((await run('M49.A03', { name: 'sal', includeArchived: true })).total).toBe(1);
  });

  it('rename keeps names unique', async () => {
    const [t1, t2] = store.c('teams').all();
    await expect(run('M49.A04', { id: t1!.id, name: t2!.name.toLowerCase() })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await run('M49.A04', { id: t1!.id, name: 'Renamed' })).toMatchObject({ name: 'Renamed' });
  });

  it('add/remove member; removing the manager clears the manager', async () => {
    const [a, b] = active();
    const t = await run('M49.A01', { name: 'Ops', memberIds: [a!.id], managerId: a!.id });
    expect((await run('M49.A05', { id: t.id, userId: b!.id })).memberIds).toEqual([a!.id, b!.id]);
    await expect(run('M49.A05', { id: t.id, userId: b!.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    const off = store.c('users').find((u) => u.status === 'deactivated')[0]!;
    await expect(run('M49.A05', { id: t.id, userId: off.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(await run('M49.A06', { id: t.id, userId: a!.id })).toMatchObject({ memberIds: [b!.id], managerId: null });
    await expect(run('M49.A06', { id: t.id, userId: a!.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('assign manager: must be a member', async () => {
    const [a, b] = active();
    const t = await run('M49.A01', { name: 'Ops', memberIds: [a!.id] });
    await expect(run('M49.A07', { id: t.id, managerId: b!.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect((await run('M49.A07', { id: t.id, managerId: a!.id })).managerId).toBe(a!.id);
    await expect(run('M49.A07', { id: t.id, managerId: a!.id })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('strategy: change and reject no-op', async () => {
    const t = store.c('teams').all()[0]!;
    await expect(run('M49.A08', { id: t.id, assignmentStrategy: t.assignmentStrategy })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await run('M49.A08', { id: t.id, assignmentStrategy: 'manual' })).toMatchObject({ assignmentStrategy: 'manual' });
  });

  it('workload: items {userId,name,role,status,openTasks,capacity,available} with the configured capacity', async () => {
    const [a, b] = active();
    const t = await run('M49.A01', { name: 'Ops', memberIds: [a!.id, b!.id] });
    const mkTasks = (ownerId: string, n: number, status: 'open' | 'completed' = 'open') => {
      for (let i = 0; i < n; i += 1) store.c('tasks').insert({ title: 't', description: '', contactId: null, relatedEntity: null, ownerId, dueAt: null, priority: 'low', status, completedAt: null });
    };
    const base = (id: string) => store.c('tasks').count((x) => x.ownerId === id && x.status === 'open');
    const cap = CATALOG_CONFIG.teamCapacityOpenTasks;
    mkTasks(a!.id, cap - base(a!.id)); // exactly at capacity -> not available
    mkTasks(a!.id, 3, 'completed'); // completed tasks do not count
    mkTasks(b!.id, Math.max(0, cap - 1 - base(b!.id))); // one below capacity -> available
    const res = await run('M49.A09', { teamId: t.id });
    expect(res.total).toBe(2);
    const ra = res.items.find((x: { userId: string }) => x.userId === a!.id);
    const rb = res.items.find((x: { userId: string }) => x.userId === b!.id);
    expect(ra).toEqual({ userId: a!.id, name: a!.name, role: a!.role, status: 'active', openTasks: cap, capacity: cap, available: false });
    expect(rb).toMatchObject({ openTasks: Math.max(base(b!.id), 0), capacity: cap });
    expect(rb.available).toBe(rb.openTasks < cap);
    expect(Object.keys(ra).sort()).toEqual(['available', 'capacity', 'name', 'openTasks', 'role', 'status', 'userId']);
  });

  it('workload: non-active members are never available', async () => {
    const inv = store.c('users').find((u) => u.status === 'invited')[0]!;
    const team = store.c('teams').all()[0]!;
    store.c('teams').update(team.id, { memberIds: [...team.memberIds, inv.id] });
    const res = await run('M49.A09', { teamId: team.id });
    expect(res.items.find((x: { userId: string }) => x.userId === inv.id)).toMatchObject({ status: 'invited', openTasks: 0, available: false });
    await expect(run('M49.A09', { teamId: 'tem_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('workload: without a team it covers every user, role narrows it, available first then least loaded', async () => {
    const all = await run('M49.A09', {});
    expect(all.total).toBe(store.c('users').all().length);
    // available people first, each group least loaded first (D-59)
    const order = all.items.map((x: { openTasks: number; available: boolean }) => [x.available ? 0 : 1, x.openTasks]);
    expect(order).toEqual([...order].sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!));
    const firstUnavailable = all.items.findIndex((x: { available: boolean }) => !x.available);
    expect(all.items.slice(firstUnavailable).every((x: { available: boolean }) => !x.available)).toBe(true);
    const reps = await run('M49.A09', { role: 'sales_rep' });
    expect(reps.total).toBe(store.c('users').count((u) => u.role === 'sales_rep'));
    expect(reps.items.every((x: { role: string }) => x.role === 'sales_rep')).toBe(true);
    const team = store.c('teams').all()[0]!;
    const inTeam = await run('M49.A09', { teamId: team.id, role: 'sales_rep' });
    expect(inTeam.items.every((x: { userId: string; role: string }) => team.memberIds.includes(x.userId) && x.role === 'sales_rep')).toBe(true);
    await expect(run('M49.A09', { role: 'pilot' })).rejects.toThrow();
  });

  it('archive: destructive, once, frozen afterwards', async () => {
    const t = store.c('teams').all()[0]!;
    expect(await run('M49.A10', { id: t.id })).toMatchObject({ archived: true });
    await expect(run('M49.A10', { id: t.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M49.A04', { id: t.id, name: 'x' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });
});
