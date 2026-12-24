/**
 * M49 Teams. Catalog: "Organize users and shared work allocation."
 * Workload (A09): one team, everyone with a role, or both (one is required); available first, then least loaded. openTasks = tasks with status open owned by the member; available = status active and openTasks < CATALOG_CONFIG.teamCapacityOpenTasks.
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import {
  defineModule, getAction, searchAction, createAction, patchAction, archiveAction, customAction,
  contains, assertRef,
} from '../factories/index.ts';
import { CATALOG_CONFIG } from '../config.ts';
import type { Store } from '@askai/store';

const userRole = z.enum(['admin', 'manager', 'sales_rep', 'support_agent', 'marketer', 'instructor']);
const strategy = z.enum(['round_robin', 'least_busy', 'manual']);

function assertNameFree(store: Store, name: string, exceptId?: string): void {
  if (store.c('teams').count((t) => t.id !== exceptId && !t.archived && t.name.toLowerCase() === name.trim().toLowerCase()) > 0) {
    throw new ActionError('CONFLICT', `A team named "${name}" already exists`);
  }
}

function assertActiveUser(store: Store, id: string): void {
  const u = assertRef(store, 'users', id);
  if (u.status !== 'active') throw new ActionError('GUARD_FAILED', `${u.name} is ${u.status}; only active users can join teams`);
}

export default defineModule({
  id: 'M49',
  key: 'teams',
  name: 'Teams',
  description: 'Organize users and shared work allocation.',
  entity: 'teams',
  actions: [
    createAction({
      id: 'M49.A01', name: 'Create team',
      description: 'Create a team of active users with an optional manager (who must be a member) and an assignment strategy (default manual). Team names are unique among active teams.',
      synonyms: ['set up a team', 'new department', 'form a group of users', 'add team'],
      overlapGroup: 'create',
      useWhen: 'Creating a staff team.',
      needs: ['M48.A03'],
      entity: 'teams',
      input: z.object({
        name: z.string().min(1).max(120), memberIds: z.array(z.string()).max(200).optional().describe('users ids'),
        managerId: z.string().optional().describe('users id; must be in memberIds'), assignmentStrategy: strategy.optional(),
      }),
      refs: { memberIds: 'users', managerId: 'users' },
      validate: (i, ctx) => {
        assertNameFree(ctx.store, i.name);
        for (const m of new Set(i.memberIds ?? [])) assertActiveUser(ctx.store, m);
        if (i.managerId && !(i.memberIds ?? []).includes(i.managerId)) throw new ActionError('GUARD_FAILED', `Manager ${i.managerId} must be a member of the team`);
      },
      build: (i) => ({
        name: i.name.trim(), memberIds: [...new Set(i.memberIds ?? [])], managerId: i.managerId ?? null,
        assignmentStrategy: i.assignmentStrategy ?? 'manual', archived: false,
      }),
    }),

    getAction({
      id: 'M49.A02', name: 'Get team details',
      description: 'Fetch one team by id with members, manager and assignment strategy.',
      synonyms: ['show team', 'team info', 'who is in this team'],
      overlapGroup: 'get',
      useWhen: 'You have a team id. For per-member load use Get team workload.',
      entity: 'teams',
    }),

    searchAction({
      id: 'M49.A03', name: 'List teams',
      description: 'List teams, optionally filtered by name (case-insensitive contains). Archived teams are hidden unless includeArchived is true.',
      synonyms: ['show all teams', 'find team by name', 'which teams exist'],
      overlapGroup: 'search',
      useWhen: 'Looking up teams, e.g. to get a team id.',
      entity: 'teams',
      textFields: ['name'],
      filters: { name: contains('name', z.string()) },
      defaultSort: (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
    }),

    patchAction({
      id: 'M49.A04', name: 'Rename team',
      description: 'Change the name of a team. Names stay unique among active teams.',
      synonyms: ['change team name', 'call the team something else', 'relabel team'],
      overlapGroup: 'rename',
      useWhen: 'Renaming a team.',
      entity: 'teams',
      input: z.object({ id: z.string(), name: z.string().min(1).max(120) }),
      guard: (t, i, ctx) => assertNameFree(ctx.store, i.name, t.id),
      apply: (_t, i) => ({ name: i.name.trim() }),
    }),

    patchAction({
      id: 'M49.A05', name: 'Add team member',
      description: 'Add an active user to a team. Adding someone who is already a member fails with CONFLICT.',
      synonyms: ['put user in team', 'add someone to the team', 'join user to team'],
      needs: ['M48.A03', 'M49.A03'],
      kind: 'link',
      entity: 'teams',
      input: z.object({ id: z.string().describe('teams id'), userId: z.string() }),
      refs: { userId: 'users' },
      guard: (t, i, ctx) => {
        assertActiveUser(ctx.store, i.userId);
        if (t.memberIds.includes(i.userId)) throw new ActionError('CONFLICT', `User ${i.userId} is already in team ${t.id}`);
      },
      apply: (t, i) => ({ memberIds: [...t.memberIds, i.userId] }),
    }),

    patchAction({
      id: 'M49.A06', name: 'Remove team member',
      description: 'Remove a user from a team roster. If they were the team manager, the manager is cleared. The user account and their records are untouched.',
      synonyms: ['take user out of team', 'drop team member', 'kick user from team'],
      overlapGroup: 'delete',
      useWhen: 'Taking a user off a team roster (not deactivating the user).',
      needs: ['M49.A02'],
      kind: 'unlink',
      risk: 'destructive',
      entity: 'teams',
      input: z.object({ id: z.string().describe('teams id'), userId: z.string() }),
      refs: { userId: 'users' },
      guard: (t, i) => { if (!t.memberIds.includes(i.userId)) throw new ActionError('GUARD_FAILED', `User ${i.userId} is not in team ${t.id}`); },
      apply: (t, i) => ({ memberIds: t.memberIds.filter((m) => m !== i.userId), ...(t.managerId === i.userId ? { managerId: null } : {}) }),
    }),

    patchAction({
      id: 'M49.A07', name: 'Assign team manager',
      description: 'Set the manager of a team. The manager must be an active member of that team.',
      synonyms: ['make user team lead', 'set team lead', 'change team manager'],
      overlapGroup: 'assign_owner',
      useWhen: 'Choosing who manages a team.',
      needs: ['M49.A02'],
      kind: 'link',
      entity: 'teams',
      input: z.object({ id: z.string().describe('teams id'), managerId: z.string() }),
      refs: { managerId: 'users' },
      guard: (t, i, ctx) => {
        if (!t.memberIds.includes(i.managerId)) throw new ActionError('GUARD_FAILED', `User ${i.managerId} must be a member of team ${t.id} to manage it`);
        assertActiveUser(ctx.store, i.managerId);
        if (t.managerId === i.managerId) throw new ActionError('CONFLICT', `User ${i.managerId} already manages team ${t.id}`);
      },
      apply: (_t, i) => ({ managerId: i.managerId }),
    }),

    patchAction({
      id: 'M49.A08', name: 'Set team assignment strategy',
      description: 'Choose how new work is allocated within the team: round_robin, least_busy or manual.',
      synonyms: ['change routing rule', 'set auto assignment method', 'distribute work evenly'],
      entity: 'teams',
      input: z.object({ id: z.string(), assignmentStrategy: strategy }),
      guard: (t, i) => { if (t.assignmentStrategy === i.assignmentStrategy) throw new ActionError('CONFLICT', `Team ${t.id} already uses ${i.assignmentStrategy}`); },
      apply: (_t, i) => ({ assignmentStrategy: i.assignmentStrategy }),
    }),

    customAction({
      id: 'M49.A09', name: 'Get team workload',
      description: `Who is available and how loaded each person is: use it to choose people before assigning or spreading work. Give teamId for one team, or role for everyone with that role (e.g. support_agent for tickets, sales_rep for leads and deals), or both; one of them is required. Items {userId, name, role, status, openTasks, capacity, available}, available people first, each group least loaded first, so the first item is the least-loaded available person. openTasks counts open tasks owned by the person; available = user is active and openTasks < capacity (${CATALOG_CONFIG.teamCapacityOpenTasks}). Keep only available ones before assigning.`,
      synonyms: ['who has capacity', 'team load', 'who is free to take work', 'how busy is the team', 'available members', 'least loaded', 'lowest workload'],
      needs: ['M49.A03'],
      entity: 'teams', risk: 'read',
      input: z.object({
        teamId: z.string().optional().describe('teams id; or give role instead'),
        role: userRole.optional(),
      }),
      output: z.object({
        items: z.array(z.object({
          userId: z.string(), name: z.string(), role: z.string(), status: z.string(),
          openTasks: z.number(), capacity: z.number(), available: z.boolean(),
        })),
        total: z.number(),
      }),
      handler: (i, ctx) => {
        // A pool of everyone mixes roles: a ticket went to whoever was least loaded overall (D-59).
        if (i.teamId === undefined && i.role === undefined) throw new ActionError('VALIDATION', 'Give teamId or role: who should be considered for this work?');
        const ids = i.teamId === undefined
          ? ctx.store.c('users').all().map((u) => u.id)
          : assertRef(ctx.store, 'teams', i.teamId).memberIds;
        const capacity = CATALOG_CONFIG.teamCapacityOpenTasks;
        const users = ids.map((id) => assertRef(ctx.store, 'users', id)).filter((u) => i.role === undefined || u.role === i.role);
        const items = users.map((u) => {
          const openTasks = ctx.store.c('tasks').count((t) => t.ownerId === u.id && t.status === 'open');
          return { userId: u.id, name: u.name, role: u.role, status: u.status, openTasks, capacity, available: u.status === 'active' && openTasks < capacity };
        });
        // Available people first, then least loaded, so the first item is the one to give work to (D-59); ties keep
        // the team's (or the user list's) order.
        items.sort((a, b) => Number(b.available) - Number(a.available) || a.openTasks - b.openTasks);
        return { items, total: items.length };
      },
    }),

    archiveAction({
      id: 'M49.A10', name: 'Archive team',
      description: 'Archive a team: it is hidden from lists and cannot be edited. Members and records are kept; users stay active.',
      synonyms: ['retire team', 'close down team', 'disband team', 'remove team'],
      overlapGroup: 'archive',
      useWhen: 'Retiring a team. This does not deactivate its users.',
      entity: 'teams',
    }),
  ],
});
