/**
 * M44 Memberships. Catalog: "Manage access packages spanning courses and communities."
 * A plan bundles entitlements (course / community / product). A membership grants a plan to a contact for a period.
 * Access rule (D-09): allowed when some membership of the contact is status=active, started, not expired, and its plan has the entitlement.
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import {
  defineModule, getAction, searchAction, createAction, patchAction, transitionAction, customAction,
  derived, assertRef,
} from '../factories/index.ts';
import type { Store } from '@askai/store';
import { isExpired } from './_shared-e.ts';

const iso = z.string().describe('ISO-8601 date-time');
const entType = z.enum(['course', 'community', 'product']);
const entRef = z.object({ type: entType, refId: z.string() });
const ENT_ENTITY = { course: 'courses', community: 'communities', product: 'products' } as const;

function checkEntitlement(store: Store, type: z.infer<typeof entType>, refId: string): void {
  assertRef(store, ENT_ENTITY[type], refId);
}

const accessReason = z.enum(['active_membership', 'no_membership', 'no_entitlement', 'membership_revoked', 'membership_expired', 'membership_not_started']);

export default defineModule({
  id: 'M44',
  key: 'memberships',
  name: 'Memberships',
  description: 'Manage access packages spanning courses and communities.',
  entity: 'membershipPlans',
  actions: [
    createAction({
      id: 'M44.A01', name: 'Create membership plan',
      description: 'Create an access package (plan) with a name and optional entitlements to courses, communities or products. Names are unique.',
      synonyms: ['new membership tier', 'add access package', 'set up a membership', 'create subscription plan for content'],
      overlapGroup: 'create',
      useWhen: 'Defining a membership plan (the package). To give one to a person use Grant membership to contact.',
      entity: 'membershipPlans',
      input: z.object({
        name: z.string().min(1).max(120), description: z.string().max(2000).optional(),
        entitlements: z.array(entRef).max(50).optional().describe('what the plan unlocks'),
        priceId: z.string().optional().describe('prices id'),
      }),
      refs: { priceId: 'prices' },
      validate: (i, ctx) => {
        if (ctx.store.c('membershipPlans').count((p) => p.name.toLowerCase() === i.name.trim().toLowerCase()) > 0) {
          throw new ActionError('CONFLICT', `A plan named "${i.name}" already exists`);
        }
        for (const e of i.entitlements ?? []) checkEntitlement(ctx.store, e.type, e.refId);
      },
      build: (i) => {
        const seen = new Set<string>();
        const entitlements = (i.entitlements ?? []).filter((e) => { const k = `${e.type}:${e.refId}`; if (seen.has(k)) return false; seen.add(k); return true; });
        return { name: i.name.trim(), description: i.description ?? '', entitlements, priceId: i.priceId ?? null };
      },
    }),

    getAction({
      id: 'M44.A02', name: 'Get membership plan',
      description: 'Fetch one membership plan by id with its entitlements.',
      synonyms: ['show plan', 'plan details', 'what does this membership include'],
      overlapGroup: 'get',
      useWhen: 'You have a plan id. For a contact\'s membership record use Check member access.',
      entity: 'membershipPlans',
    }),

    searchAction({
      id: 'M44.A03', name: 'List membership plans',
      description: 'List membership plans, optionally filtered by name text or by the course / community / product they include.',
      synonyms: ['show all plans', 'which memberships exist', 'plans that include this course'],
      overlapGroup: 'search',
      useWhen: 'Browsing the plan catalogue.',
      entity: 'membershipPlans',
      textFields: ['name', 'description'],
      filters: {
        includesRefId: derived(z.string().describe('course, community or product id the plan must include'), (rec, id) =>
          (rec as { entitlements: { refId: string }[] }).entitlements.some((e) => e.refId === id)),
        entitlementType: derived(entType, (rec, t) => (rec as { entitlements: { type: string }[] }).entitlements.some((e) => e.type === t)),
      },
      defaultSort: (a, b) => a.name.localeCompare(b.name),
    }),

    patchAction({
      id: 'M44.A04', name: 'Update plan description',
      description: "Replace a membership plan's description (and optionally its name).",
      synonyms: ['edit plan text', 'rename plan', 'change plan blurb'],
      entity: 'membershipPlans',
      input: z.object({ id: z.string(), description: z.string().max(2000), name: z.string().min(1).max(120).optional() }),
      guard: (p, i, ctx) => {
        if (i.name && ctx.store.c('membershipPlans').count((x) => x.id !== p.id && x.name.toLowerCase() === i.name!.trim().toLowerCase()) > 0) {
          throw new ActionError('CONFLICT', `A plan named "${i.name}" already exists`);
        }
      },
      apply: (_p, i) => ({ description: i.description, ...(i.name ? { name: i.name.trim() } : {}) }),
    }),

    patchAction({
      id: 'M44.A05', name: 'Add plan entitlement',
      description: 'Add a course, community or product to a plan. Existing members of the plan get the new access immediately (access is derived).',
      synonyms: ['include course in plan', 'add community to membership', 'unlock content in plan'],
      overlapGroup: 'create',
      useWhen: 'Adding something a plan unlocks.',
      kind: 'link',
      entity: 'membershipPlans',
      input: z.object({ id: z.string(), type: entType, refId: z.string() }),
      guard: (p, i, ctx) => {
        checkEntitlement(ctx.store, i.type, i.refId);
        if (p.entitlements.some((e) => e.type === i.type && e.refId === i.refId)) throw new ActionError('CONFLICT', `Plan ${p.id} already includes ${i.type} ${i.refId}`);
      },
      apply: (p, i) => ({ entitlements: [...p.entitlements, { type: i.type, refId: i.refId }] }),
    }),

    patchAction({
      id: 'M44.A06', name: 'Remove plan entitlement',
      description: 'Remove a course, community or product from a plan. Current members lose that access immediately (access is derived from the plan).',
      synonyms: ['take course out of plan', 'drop entitlement', 'stop including community in membership'],
      overlapGroup: 'delete',
      useWhen: 'Removing something a plan unlocks. Does not touch the memberships themselves.',
      kind: 'unlink',
      risk: 'destructive',
      entity: 'membershipPlans',
      input: z.object({ id: z.string(), type: entType, refId: z.string() }),
      guard: (p, i) => {
        if (!p.entitlements.some((e) => e.type === i.type && e.refId === i.refId)) throw new ActionError('GUARD_FAILED', `Plan ${p.id} does not include ${i.type} ${i.refId}`);
      },
      apply: (p, i) => ({ entitlements: p.entitlements.filter((e) => !(e.type === i.type && e.refId === i.refId)) }),
    }),

    createAction({
      id: 'M44.A07', name: 'Grant membership to contact',
      description: 'Give a contact a membership plan, starting now (or startsAt) with an optional expiry. Fails if the contact already holds an active, unexpired membership of the same plan.',
      synonyms: ['add contact to plan', 'give member access', 'sign contact up to membership', 'enrol in membership'],
      needs: ['M44.A03', 'M01.A03'],
      entity: 'memberships',
      input: z.object({ planId: z.string(), contactId: z.string(), startsAt: iso.optional(), expiresAt: iso.optional() }),
      refs: { planId: 'membershipPlans', contactId: 'contacts' },
      validate: (i, ctx) => {
        const now = ctx.clock.now();
        const start = i.startsAt ?? now.toISOString();
        if (i.expiresAt && !(Date.parse(i.expiresAt) > Date.parse(start))) throw new ActionError('VALIDATION', 'expiresAt must be after startsAt');
        if (i.expiresAt && Date.parse(i.expiresAt) <= now.getTime()) throw new ActionError('VALIDATION', 'expiresAt must be in the future');
        const dup = ctx.store.c('memberships').find((m) => m.planId === i.planId && m.contactId === i.contactId && m.status === 'active' && !isExpired(m.expiresAt, now));
        if (dup.length > 0) throw new ActionError('CONFLICT', `Contact ${i.contactId} already holds active membership ${dup[0]!.id} for plan ${i.planId}`);
      },
      build: (i, ctx) => ({
        planId: i.planId, contactId: i.contactId, status: 'active' as const,
        startsAt: i.startsAt ?? ctx.clock.now().toISOString(), expiresAt: i.expiresAt ?? null,
      }),
    }),

    patchAction({
      id: 'M44.A08', name: 'Set membership expiry',
      description: 'Set or clear (null) when a membership ends. Extending an expired membership into the future reactivates it; a date in the past expires it. Revoked memberships cannot be changed.',
      synonyms: ['extend membership', 'change membership end date', 'make membership lifetime', 'shorten membership'],
      entity: 'memberships',
      input: z.object({ id: z.string().describe('memberships id'), expiresAt: iso.nullable() }),
      guard: (m, i) => {
        if (m.status === 'revoked') throw new ActionError('GUARD_FAILED', `Membership ${m.id} is revoked`);
        if (i.expiresAt !== null && !(Date.parse(i.expiresAt) > Date.parse(m.startsAt))) throw new ActionError('VALIDATION', 'expiresAt must be after the membership start');
      },
      apply: (_m, i, ctx) => {
        const expired = i.expiresAt !== null && Date.parse(i.expiresAt) <= ctx.clock.now().getTime();
        return { expiresAt: i.expiresAt, status: expired ? ('expired' as const) : ('active' as const) };
      },
    }),

    transitionAction({
      id: 'M44.A09', name: 'Revoke membership',
      description: 'Immediately end a contact\'s active membership and its access. The record is kept as revoked and cannot be reactivated (grant a new one instead).',
      synonyms: ['cancel membership', 'remove member access', 'take away membership', 'terminate membership'],
      overlapGroup: 'cancel',
      useWhen: 'Ending a contact\'s membership. For subscriptions (billing) use the subscriptions module.',
      entity: 'memberships', to: 'revoked', from: ['active', 'expired'], risk: 'destructive',
    }),

    customAction({
      id: 'M44.A10', name: 'Check member access',
      description: 'Decide whether a contact can access a course, community or product through their memberships. Returns {allowed, reason}: allowed only if a membership is active, has started, is not past its expiry, and its plan includes the entitlement.',
      synonyms: ['does contact have access', 'is member allowed', 'can they see this course', 'verify membership access'],
      needs: ['M01.A03', 'M40.A03'],
      entity: 'memberships', risk: 'read',
      input: z.object({ contactId: z.string(), type: entType, refId: z.string().describe('course, community or product id') }),
      output: z.object({ allowed: z.boolean(), reason: accessReason, membershipId: z.string().nullable(), planId: z.string().nullable() }),
      handler: (i, ctx) => {
        assertRef(ctx.store, 'contacts', i.contactId);
        const now = ctx.clock.now();
        const mine = ctx.store.c('memberships').find((m) => m.contactId === i.contactId);
        if (mine.length === 0) return { allowed: false, reason: 'no_membership' as const, membershipId: null, planId: null };
        const matching = mine.filter((m) => {
          const plan = ctx.store.c('membershipPlans').get(m.planId);
          return !!plan && plan.entitlements.some((e) => e.type === i.type && e.refId === i.refId);
        });
        if (matching.length === 0) return { allowed: false, reason: 'no_entitlement' as const, membershipId: null, planId: null };
        const ok = matching.find((m) => m.status === 'active' && Date.parse(m.startsAt) <= now.getTime() && !isExpired(m.expiresAt, now));
        if (ok) return { allowed: true, reason: 'active_membership' as const, membershipId: ok.id, planId: ok.planId };
        // No usable membership: report the most informative reason (not started > expired > revoked).
        const pick = (m: (typeof matching)[number]): z.infer<typeof accessReason> =>
          m.status === 'revoked' ? 'membership_revoked'
            : m.status === 'expired' || isExpired(m.expiresAt, now) ? 'membership_expired'
              : 'membership_not_started';
        const order = ['membership_not_started', 'membership_expired', 'membership_revoked'] as const;
        const reasons = matching.map((m) => ({ m, r: pick(m) }));
        reasons.sort((a, b) => order.indexOf(a.r as (typeof order)[number]) - order.indexOf(b.r as (typeof order)[number]));
        const best = reasons[0]!;
        return { allowed: false, reason: best.r, membershipId: best.m.id, planId: best.m.planId };
      },
    }),
  ],
});
