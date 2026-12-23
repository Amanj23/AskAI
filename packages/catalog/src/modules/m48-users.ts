/**
 * M48 Users. Catalog: "Manage platform user accounts and access."
 * Rules (D-09): the platform always keeps at least one active admin. Deactivation is logical: the user record, history
 * and ownership of existing records stay, but the user is removed from team rosters so new work is not routed to them.
 * Permissions are derived from role (ROLE_PERMISSIONS below).
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import {
  defineModule, getAction, searchAction, createAction, patchAction, customAction,
  eq, derived, assertRef, emitExternal,
} from '../factories/index.ts';
import { ENTITIES } from '@askai/store';
import type { EntityTypes, Store } from '@askai/store';

type User = EntityTypes['users'];
const role = z.enum(['admin', 'manager', 'sales_rep', 'support_agent', 'marketer', 'instructor']);
const status = z.enum(['active', 'invited', 'deactivated']);

export const ROLE_PERMISSIONS: Record<User['role'], string[]> = {
  admin: ['*'],
  manager: ['contacts.read', 'contacts.write', 'leads.write', 'opportunities.write', 'tasks.write', 'tickets.write', 'reports.read', 'reports.write', 'teams.manage', 'users.read'],
  sales_rep: ['contacts.read', 'contacts.write', 'leads.write', 'opportunities.write', 'tasks.write', 'messages.send', 'appointments.write'],
  support_agent: ['contacts.read', 'tickets.write', 'tasks.write', 'messages.send', 'reviews.respond'],
  marketer: ['contacts.read', 'campaigns.write', 'content.publish', 'messages.send', 'reports.read'],
  instructor: ['courses.write', 'lessons.write', 'enrollments.read', 'communities.moderate'],
};

function activeAdmins(store: Store): User[] {
  return store.c('users').find((u) => u.role === 'admin' && u.status === 'active');
}

/** Throws unless at least one other active admin would remain. */
function assertNotLastAdmin(store: Store, user: User, what: string): void {
  if (user.role === 'admin' && user.status === 'active' && activeAdmins(store).filter((a) => a.id !== user.id).length === 0) {
    throw new ActionError('GUARD_FAILED', `Cannot ${what} ${user.name}: they are the last active admin`);
  }
}

function assertEmailFree(store: Store, email: string, exceptId?: string): void {
  if (store.c('users').count((u) => u.id !== exceptId && u.email.toLowerCase() === email.toLowerCase()) > 0) {
    throw new ActionError('CONFLICT', `A user with email ${email} already exists`);
  }
}

export default defineModule({
  id: 'M48',
  key: 'users',
  name: 'Users',
  description: 'Manage platform user accounts and access.',
  entity: 'users',
  stateMachine: { invited: ['active', 'deactivated'], active: ['deactivated'], deactivated: ['active'] },
  actions: [
    createAction({
      id: 'M48.A01', name: 'Invite user',
      description: 'Invite a new teammate by email with a role. Sends an invitation (simulated outbox) and creates the user with status "invited". Emails must be unique.',
      synonyms: ['add a teammate', 'send invite to new user', 'onboard staff member', 'invite colleague'],
      overlapGroup: 'send',
      useWhen: 'Bringing a new platform user (staff) in. Contacts (customers) are created in M01.',
      entity: 'users',
      risk: 'external',
      input: z.object({ name: z.string().min(1).max(120), email: z.email().max(200), role }),
      validate: (i, ctx) => assertEmailFree(ctx.store, i.email),
      build: (i, ctx) => {
        emitExternal(ctx, 'email', { kind: 'user_invitation', to: i.email, name: i.name, role: i.role });
        return { name: i.name.trim(), email: i.email.toLowerCase(), role: i.role, status: 'invited' as const, lastLoginAt: null };
      },
    }),

    getAction({
      id: 'M48.A02', name: 'Get user profile',
      description: 'Fetch one platform user by id with name, email, role, status and last login.',
      synonyms: ['show user', 'who is this user', 'user info', 'staff member details'],
      overlapGroup: 'get',
      useWhen: 'You have a user id. Contacts (customers) are in M01.',
      entity: 'users',
    }),

    searchAction({
      id: 'M48.A03', name: 'List users',
      description: 'List platform users, optionally by name/email text, role, status or team membership. Shows who exists, not who has capacity: to pick available or least-loaded people, use Get team workload (M49.A09).',
      synonyms: ['show team members', 'who are the admins', 'active users', 'staff list'],
      overlapGroup: 'search',
      useWhen: 'Looking up staff users (e.g. to find an owner id). For customers use Search contacts.',
      entity: 'users',
      textFields: ['name', 'email'],
      nameFields: ['name'],
      filters: {
        role: eq('role', role),
        status: eq('status', status),
        teamId: derived(z.string().describe('teams id'), (rec, teamId, ctx) =>
          ctx.store.c('teams').get(teamId)?.memberIds.includes((rec as User).id) ?? false),
      },
      defaultSort: (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
    }),

    patchAction({
      id: 'M48.A04', name: 'Update user profile',
      description: "Change a user's display name and/or email. Role and status have their own actions.",
      synonyms: ['edit user', 'rename user', 'change user email', 'fix staff details'],
      entity: 'users',
      input: z.object({ id: z.string(), name: z.string().min(1).max(120).optional(), email: z.email().max(200).optional() }),
      guard: (u, i, ctx) => {
        if (i.name === undefined && i.email === undefined) throw new ActionError('VALIDATION', 'Provide a name or an email to change');
        if (i.email) assertEmailFree(ctx.store, i.email, u.id);
      },
      apply: (_u, i) => ({ ...(i.name ? { name: i.name.trim() } : {}), ...(i.email ? { email: i.email.toLowerCase() } : {}) }),
    }),

    patchAction({
      id: 'M48.A05', name: 'Assign user role',
      description: 'Set a user\'s role (admin, manager, sales_rep, support_agent, marketer, instructor). Permissions follow the role. Cannot demote the last active admin or change a deactivated user.',
      synonyms: ['change user role', 'promote user', 'make user admin', 'set permissions level'],
      overlapGroup: 'assign_owner',
      useWhen: 'Changing a user\'s role. Not for assigning record ownership.',
      kind: 'link',
      entity: 'users',
      input: z.object({ id: z.string(), role }),
      guard: (u, i, ctx) => {
        if (u.status === 'deactivated') throw new ActionError('GUARD_FAILED', `${u.name} is deactivated`);
        if (u.role === i.role) throw new ActionError('CONFLICT', `${u.name} is already ${i.role}`);
        assertNotLastAdmin(ctx.store, u, 'change the role of');
      },
      apply: (_u, i) => ({ role: i.role }),
    }),

    patchAction({
      id: 'M48.A06', name: 'Revoke user role',
      description: 'Remove a role from a user. Every user holds exactly one role, so they fall back to the least-privileged role (support_agent unless fallbackRole is given). Cannot revoke the last active admin.',
      synonyms: ['remove admin rights', 'demote user', 'take away role', 'strip permissions'],
      overlapGroup: 'delete',
      useWhen: 'Taking a role away from a user. To switch to a specific new role use Assign user role.',
      kind: 'unlink',
      risk: 'destructive',
      entity: 'users',
      input: z.object({
        id: z.string(), role: role.describe('the role being revoked; must match the current role'),
        fallbackRole: z.enum(['manager', 'sales_rep', 'support_agent', 'marketer', 'instructor']).default('support_agent'),
      }),
      guard: (u, i, ctx) => {
        if (u.status === 'deactivated') throw new ActionError('GUARD_FAILED', `${u.name} is deactivated`);
        if (u.role !== i.role) throw new ActionError('GUARD_FAILED', `${u.name} does not hold role ${i.role} (current role: ${u.role})`);
        if (i.fallbackRole === i.role) throw new ActionError('VALIDATION', 'fallbackRole must differ from the revoked role');
        assertNotLastAdmin(ctx.store, u, 'revoke the role of');
      },
      apply: (_u, i) => ({ role: i.fallbackRole }),
    }),

    customAction({
      id: 'M48.A07', name: 'Deactivate user',
      description: 'Deactivate a user account: they can no longer sign in or receive work, and are removed from team rosters (and as team manager). The user record and history are kept and nothing they own is deleted. Cannot deactivate the last active admin.',
      synonyms: ['disable user', 'offboard staff member', 'remove user access', 'suspend account'],
      overlapGroup: 'delete',
      useWhen: 'Offboarding a staff user. Reversible with Reactivate user (team membership is not restored).',
      kind: 'transition', entity: 'users', risk: 'destructive', idempotent: false,
      input: z.object({ id: z.string().describe('users id') }),
      output: z.object({ user: ENTITIES.users.schema, removedFromTeamIds: z.array(z.string()), clearedManagerOfTeamIds: z.array(z.string()) }),
      handler: (i, ctx) => {
        const u = assertRef(ctx.store, 'users', i.id);
        if (u.status === 'deactivated') throw new ActionError('CONFLICT', `${u.name} is already deactivated`);
        assertNotLastAdmin(ctx.store, u, 'deactivate');
        const removed: string[] = [];
        const cleared: string[] = [];
        for (const t of ctx.store.c('teams').find((x) => x.memberIds.includes(u.id) || x.managerId === u.id)) {
          const wasManager = t.managerId === u.id;
          ctx.store.c('teams').update(t.id, { memberIds: t.memberIds.filter((m) => m !== u.id), ...(wasManager ? { managerId: null } : {}) });
          if (t.memberIds.includes(u.id)) removed.push(t.id);
          if (wasManager) cleared.push(t.id);
        }
        const user = ctx.store.c('users').update(u.id, { status: 'deactivated' }).after!;
        return { user, removedFromTeamIds: removed, clearedManagerOfTeamIds: cleared };
      },
    }),

    patchAction({
      id: 'M48.A08', name: 'Reactivate user',
      description: 'Re-enable a deactivated user (status active). Their previous team memberships are not restored; add them back to teams explicitly.',
      synonyms: ['re-enable user', 'restore user access', 'bring back staff member', 'unsuspend account'],
      kind: 'transition',
      entity: 'users',
      input: z.object({ id: z.string() }),
      guard: (u) => { if (u.status !== 'deactivated') throw new ActionError('INVALID_TRANSITION', `${u.name} is ${u.status}, not deactivated`, { from: u.status, to: 'active' }); },
      apply: () => ({ status: 'active' as const }),
    }),

    customAction({
      id: 'M48.A09', name: 'List user permissions',
      description: 'List the permissions a user has, derived from their role. Deactivated users have none; "*" means full access (admin).',
      synonyms: ['what can this user do', 'user access rights', 'show permissions', 'role capabilities'],
      needs: ['M48.A03'],
      entity: 'users', risk: 'read',
      input: z.object({ id: z.string().describe('users id') }),
      output: z.object({ userId: z.string(), role, status, permissions: z.array(z.string()) }),
      handler: (i, ctx) => {
        const u = assertRef(ctx.store, 'users', i.id);
        return { userId: u.id, role: u.role, status: u.status, permissions: u.status === 'deactivated' ? [] : [...ROLE_PERMISSIONS[u.role]] };
      },
    }),

    customAction({
      id: 'M48.A10', name: 'View user audit activity',
      description: 'Show recent audit-log activity for a user: changes to the user record itself plus changes to records they own or authored, newest first. Optional time window and paging.',
      synonyms: ['what did this user change', 'user activity log', 'audit trail for user', 'recent actions by user'],
      needs: ['M48.A03'],
      entity: 'users', risk: 'read',
      input: z.object({
        id: z.string().describe('users id'), from: z.string().optional().describe('ISO-8601 lower bound'), to: z.string().optional().describe('ISO-8601 upper bound'),
        limit: z.number().int().min(1).max(200).default(25), offset: z.number().int().min(0).default(0),
      }),
      output: z.object({
        items: z.array(z.object({ at: z.string(), entity: z.string(), recordId: z.string(), op: z.string(), changedFields: z.array(z.string()), relation: z.enum(['subject', 'owner', 'author']) })),
        total: z.number(),
      }),
      handler: (i, ctx) => {
        const u = assertRef(ctx.store, 'users', i.id);
        const from = i.from ? Date.parse(i.from) : -Infinity;
        const to = i.to ? Date.parse(i.to) : Infinity;
        const ownerKeys = ['ownerId', 'hostId', 'instructorId'];
        const rows: { at: string; entity: string; recordId: string; op: string; changedFields: string[]; relation: 'subject' | 'owner' | 'author'; seq: number }[] = [];
        ctx.store.audit.forEach((a, seq) => {
          const t = Date.parse(a.at);
          if (t < from || t > to) return;
          const snap = (a.after ?? a.before) as Record<string, unknown> | null;
          let relation: 'subject' | 'owner' | 'author' | null = null;
          if (a.entity === 'users' && a.id === u.id) relation = 'subject';
          else if (snap && ownerKeys.some((k) => snap[k] === u.id)) relation = 'owner';
          else if (snap && snap.authorId === u.id) relation = 'author';
          if (!relation) return;
          const b = (a.before ?? {}) as Record<string, unknown>;
          const af = (a.after ?? {}) as Record<string, unknown>;
          const changedFields = a.op === 'update'
            ? Object.keys(af).filter((k) => k !== 'updatedAt' && JSON.stringify(af[k]) !== JSON.stringify(b[k]))
            : [];
          rows.push({ at: a.at, entity: a.entity, recordId: a.id, op: a.op, changedFields, relation, seq });
        });
        rows.sort((x, y) => Date.parse(y.at) - Date.parse(x.at) || y.seq - x.seq);
        return { items: rows.slice(i.offset, i.offset + i.limit).map((r) => ({ at: r.at, entity: r.entity, recordId: r.recordId, op: r.op, changedFields: r.changedFields, relation: r.relation })), total: rows.length };
      },
    }),
  ],
});
