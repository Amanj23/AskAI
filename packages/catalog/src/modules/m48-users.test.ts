import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type FixedClock, type Store } from '@askai/store';

let store: Store;
let ctx: HandlerContext<Store>;
beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});
import mod from './m48-users.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any

import { ROLE_PERMISSIONS } from './m48-users.ts';

describe('M48 Users', () => {
  it('has the 10 catalog actions with exact names and risk tags', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Invite user', 'Get user profile', 'List users', 'Update user profile', 'Assign user role',
      'Revoke user role', 'Deactivate user', 'Reactivate user', 'List user permissions', 'View user audit activity',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M48.A01': 'external', 'M48.A07': 'destructive', 'M48.A06': 'destructive', 'M48.A05': 'write', 'M48.A09': 'read', 'M48.A10': 'read' });
  });

  it('invite: external, creates an invited user, email unique', async () => {
    const before = store.outbox.count();
    const u = await run('M48.A01', { name: 'New Hire', email: 'New.Hire@acme-demo.test', role: 'sales_rep' });
    expect(u).toMatchObject({ status: 'invited', email: 'new.hire@acme-demo.test', lastLoginAt: null });
    expect(store.outbox.count()).toBe(before + 1);
    expect(store.outbox.all().at(-1)).toMatchObject({ channel: 'email', payload: { kind: 'user_invitation', to: 'New.Hire@acme-demo.test' } });
    await expect(run('M48.A01', { name: 'Dup', email: 'NEW.HIRE@acme-demo.test', role: 'marketer' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(store.outbox.count()).toBe(before + 1);
  });

  it('list: role, status and teamId filters', async () => {
    const team = store.c('teams').all()[0]!;
    const byTeam = await run('M48.A03', { teamId: team.id, limit: 200 });
    expect(byTeam.items.map((x: { id: string }) => x.id).sort()).toEqual([...team.memberIds].sort());
    const admins = await run('M48.A03', { role: 'admin' });
    expect(admins.items.every((x: { role: string }) => x.role === 'admin')).toBe(true);
    const off = await run('M48.A03', { status: 'deactivated' });
    expect(off.total).toBe(store.c('users').count((x) => x.status === 'deactivated'));
  });

  it('update profile: needs a change, email unique', async () => {
    const [a, b] = store.c('users').all();
    await expect(run('M48.A04', { id: a!.id })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M48.A04', { id: a!.id, email: b!.email.toUpperCase() })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await run('M48.A04', { id: a!.id, email: a!.email, name: 'Renamed' })).toMatchObject({ name: 'Renamed' });
  });

  it('role changes: no-ops, deactivated users and last-admin protection', async () => {
    const rep = store.c('users').find((u) => u.role === 'sales_rep' && u.status === 'active')[0]!;
    expect(await run('M48.A05', { id: rep.id, role: 'manager' })).toMatchObject({ role: 'manager' });
    await expect(run('M48.A05', { id: rep.id, role: 'manager' })).rejects.toMatchObject({ code: 'CONFLICT' });
    const off = store.c('users').find((u) => u.status === 'deactivated')[0]!;
    await expect(run('M48.A05', { id: off.id, role: 'manager' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const admin = store.c('users').find((u) => u.role === 'admin' && u.status === 'active')[0]!;
    expect(store.c('users').count((u) => u.role === 'admin' && u.status === 'active')).toBe(1);
    await expect(run('M48.A05', { id: admin.id, role: 'manager' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M48.A06', { id: admin.id, role: 'admin' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(store.c('users').require(admin.id).role).toBe('admin');
    // with a second admin the first can be demoted
    await run('M48.A05', { id: rep.id, role: 'admin' });
    expect(await run('M48.A05', { id: admin.id, role: 'manager' })).toMatchObject({ role: 'manager' });
  });

  it('revoke role: must match, falls back to the least-privileged role', async () => {
    const mgr = store.c('users').find((u) => u.role === 'manager')[0]!;
    await expect(run('M48.A06', { id: mgr.id, role: 'marketer' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M48.A06', { id: mgr.id, role: 'manager', fallbackRole: 'manager' })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(await run('M48.A06', { id: mgr.id, role: 'manager' })).toMatchObject({ role: 'support_agent' });
  });

  it('deactivate: logical removal from teams, keeps the user and history, destructive', async () => {
    const team = store.c('teams').find((t) => t.managerId !== null)[0]!;
    const manager = store.c('users').require(team.managerId!);
    store.c('teams').update(team.id, { memberIds: [...team.memberIds, manager.id] });
    const rep = store.c('users').require(team.memberIds[0]!);
    const res = await run('M48.A07', { id: rep.id });
    expect(res.user).toMatchObject({ id: rep.id, status: 'deactivated' });
    expect(res.removedFromTeamIds).toContain(team.id);
    expect(store.c('teams').require(team.id).memberIds).not.toContain(rep.id);
    expect(store.c('users').get(rep.id)).toBeDefined();

    const res2 = await run('M48.A07', { id: manager.id });
    expect(res2.clearedManagerOfTeamIds).toContain(team.id);
    expect(store.c('teams').require(team.id).managerId).toBeNull();
    await expect(run('M48.A07', { id: rep.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(store.audit.some((a) => a.entity === 'teams' && a.id === team.id && a.op === 'update')).toBe(true);
  });

  it('deactivate refuses the last active admin and changes nothing', async () => {
    const admin = store.c('users').find((u) => u.role === 'admin' && u.status === 'active')[0]!;
    const before = store.hash();
    await expect(run('M48.A07', { id: admin.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(store.hash()).toBe(before);
  });

  it('reactivate: only deactivated users; team membership is not restored', async () => {
    const off = store.c('users').find((u) => u.status === 'deactivated')[0]!;
    expect(await run('M48.A08', { id: off.id })).toMatchObject({ status: 'active' });
    await expect(run('M48.A08', { id: off.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
  });

  it('permissions derive from role; deactivated users have none', async () => {
    const mgr = store.c('users').find((u) => u.role === 'manager')[0]!;
    expect((await run('M48.A09', { id: mgr.id })).permissions).toEqual(ROLE_PERMISSIONS.manager);
    const admin = store.c('users').find((u) => u.role === 'admin')[0]!;
    expect((await run('M48.A09', { id: admin.id })).permissions).toEqual(['*']);
    const off = store.c('users').find((u) => u.status === 'deactivated')[0]!;
    expect((await run('M48.A09', { id: off.id })).permissions).toEqual([]);
  });

  it('audit activity reads the store audit log, newest first', async () => {
    const rep = store.c('users').find((u) => u.role === 'sales_rep' && u.status === 'active')[0]!;
    expect((await run('M48.A10', { id: rep.id })).total).toBe(0); // seed clears the audit log
    await run('M48.A05', { id: rep.id, role: 'manager' });
    (store.clock as FixedClock).advance(60_000);
    const task = await (async () => store.c('tasks').insert({
      title: 'x', description: '', contactId: null, relatedEntity: null, ownerId: rep.id, dueAt: null, priority: 'low', status: 'open', completedAt: null,
    }))();
    const res = await run('M48.A10', { id: rep.id });
    expect(res.items.map((x: { entity: string; relation: string }) => `${x.entity}:${x.relation}`)).toEqual(['tasks:owner', 'users:subject']);
    expect(res.items[1].changedFields).toEqual(['role']);
    expect(res.items[0].recordId).toBe(task.id);
    const windowed = await run('M48.A10', { id: rep.id, from: new Date(store.clock.now().getTime() - 30_000).toISOString() });
    expect(windowed.total).toBe(1);
    expect((await run('M48.A10', { id: rep.id, limit: 1, offset: 1 })).items).toHaveLength(1);
  });
});
