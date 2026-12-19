/**
 * M36 Funnels. Catalog: "Configure ordered journeys toward conversion."
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import { defineModule, getAction, searchAction, createAction, patchAction, transitionAction, customAction, assertRef, eq } from '../factories/index.ts';
import { nextSubId, assertPermutation } from './_shared-d.ts';

const status = z.enum(['draft', 'published']);
const goalType = z.enum(['form_submit', 'purchase', 'booking']);
const requireDraft = (f: { id: string; status: string }): void => {
  if (f.status === 'published') throw new ActionError('GUARD_FAILED', `Funnel ${f.id} is published; only draft funnels can change structure`);
};
const reindex = <T extends { order: number }>(steps: T[]): T[] => steps.map((s, i) => ({ ...s, order: i }));

export default defineModule({
  id: 'M36',
  key: 'funnels',
  name: 'Funnels',
  description: 'Configure ordered journeys toward conversion.',
  entity: 'funnels',
  actions: [
    createAction({
      id: 'M36.A01', name: 'Create funnel',
      description: 'Create an empty draft funnel. Add ordered steps, link landing pages and set a goal before publishing.',
      synonyms: ['new funnel', 'build a sales funnel', 'start a conversion journey'],
      overlapGroup: 'create', useWhen: 'Creating a multi-step conversion journey.', entity: 'funnels',
      input: z.object({ name: z.string().min(1).max(120) }),
      validate: (i, ctx) => {
        if (ctx.store.c('funnels').count((f) => f.name.toLowerCase() === i.name.toLowerCase()) > 0) throw new ActionError('CONFLICT', `A funnel named "${i.name}" already exists`);
      },
      build: (i) => ({ name: i.name, status: 'draft' as const, steps: [], goal: null }),
    }),

    getAction({
      id: 'M36.A02', name: 'Get funnel definition',
      description: 'Fetch one funnel with its ordered steps, linked landing pages and goal.',
      synonyms: ['show funnel', 'funnel steps', 'funnel setup'],
      overlapGroup: 'get', useWhen: 'The record is a funnel.', needs: ['M36.A03'], entity: 'funnels',
    }),

    searchAction({
      id: 'M36.A03', name: 'List funnels',
      description: 'List funnels by name or status.',
      synonyms: ['show funnels', 'which funnels are live', 'search funnels'],
      overlapGroup: 'search', useWhen: 'Browsing funnels.', entity: 'funnels', textFields: ['name'],
      filters: { status: eq('status', status) },
      defaultSort: (a, b) => a.name.localeCompare(b.name),
    }),

    patchAction({
      id: 'M36.A04', name: 'Add funnel step',
      description: 'Append a step (optionally linked to a landing page) to a draft funnel, or insert it at a 0-based position.',
      synonyms: ['add a stage', 'new funnel stage', 'append step'],
      needs: ['M37.A03'], entity: 'funnels',
      input: z.object({ id: z.string(), name: z.string().min(1).max(120), landingPageId: z.string().optional(), position: z.number().int().min(0).optional() }),
      refs: { landingPageId: 'landingPages' },
      guard: (f, i) => {
        requireDraft(f);
        if (i.position !== undefined && i.position > f.steps.length) throw new ActionError('VALIDATION', `position must be 0..${f.steps.length}`);
      },
      apply: (f, i) => {
        const step = { id: nextSubId('stp', f.steps.map((s) => s.id)), name: i.name, order: 0, landingPageId: i.landingPageId ?? null, visits: 0, conversions: 0 };
        const steps = [...[...f.steps].sort((a, b) => a.order - b.order)];
        steps.splice(i.position ?? steps.length, 0, step);
        return { steps: reindex(steps) };
      },
    }),

    patchAction({
      id: 'M36.A05', name: 'Reorder funnel steps',
      description: 'Set the order of a draft funnel\'s steps. stepIds must be a permutation of the existing step ids.',
      synonyms: ['rearrange steps', 'move step earlier', 'change step order'],
      overlapGroup: 'reorder', useWhen: 'Reordering funnel steps.', entity: 'funnels',
      input: z.object({ id: z.string(), stepIds: z.array(z.string()).min(1) }),
      guard: (f, i) => { requireDraft(f); assertPermutation(f.steps.map((s) => s.id), i.stepIds, 'step'); },
      apply: (f, i) => ({ steps: i.stepIds.map((sid, idx) => ({ ...f.steps.find((s) => s.id === sid)!, order: idx })) }),
    }),

    patchAction({
      id: 'M36.A06', name: 'Remove funnel step',
      description: 'Remove a step from a draft funnel and renumber the rest. Fails if the step is the funnel goal step.',
      synonyms: ['delete a stage', 'drop funnel step', 'take step out'],
      risk: 'destructive', entity: 'funnels',
      input: z.object({ id: z.string(), stepId: z.string() }),
      guard: (f, i) => {
        requireDraft(f);
        if (!f.steps.some((s) => s.id === i.stepId)) throw new ActionError('NOT_FOUND', `Step ${i.stepId} is not in funnel ${f.id}`);
        if (f.goal?.stepId === i.stepId) throw new ActionError('GUARD_FAILED', `Step ${i.stepId} is the conversion goal step; change the goal first`);
      },
      apply: (f, i) => ({ steps: reindex(f.steps.filter((s) => s.id !== i.stepId).sort((a, b) => a.order - b.order)) }),
    }),

    patchAction({
      id: 'M36.A07', name: 'Link landing page to step',
      description: 'Attach an existing landing page to a funnel step (replaces any page already linked).',
      synonyms: ['connect page to stage', 'use this page for step', 'attach landing page'],
      kind: 'link', needs: ['M37.A03'], entity: 'funnels',
      input: z.object({ id: z.string(), stepId: z.string(), landingPageId: z.string() }),
      refs: { landingPageId: 'landingPages' },
      guard: (f, i) => { if (!f.steps.some((s) => s.id === i.stepId)) throw new ActionError('NOT_FOUND', `Step ${i.stepId} is not in funnel ${f.id}`); },
      apply: (f, i) => ({ steps: f.steps.map((s) => (s.id === i.stepId ? { ...s, landingPageId: i.landingPageId } : s)) }),
    }),

    patchAction({
      id: 'M36.A08', name: 'Set funnel conversion goal',
      description: 'Define what counts as a conversion (form submit, purchase or booking) and at which step it happens.',
      synonyms: ['define funnel goal', 'what counts as conversion', 'goal step'],
      entity: 'funnels',
      input: z.object({ id: z.string(), type: goalType, stepId: z.string() }),
      guard: (f, i) => { if (!f.steps.some((s) => s.id === i.stepId)) throw new ActionError('VALIDATION', `Step ${i.stepId} is not in funnel ${f.id}`); },
      apply: (_f, i) => ({ goal: { type: i.type, stepId: i.stepId } }),
    }),

    transitionAction({
      id: 'M36.A09', name: 'Publish funnel',
      description: 'Make a funnel live. Needs at least one step and every step linked to a landing page.',
      synonyms: ['launch funnel', 'go live with funnel', 'activate funnel'],
      overlapGroup: 'publish', useWhen: 'The record is a funnel.',
      entity: 'funnels', to: 'published', from: ['draft'], risk: 'external',
      guard: (f, _i, ctx) => {
        if (f.steps.length === 0) throw new ActionError('GUARD_FAILED', `Funnel ${f.id} has no steps`);
        const unlinked = f.steps.filter((s) => !s.landingPageId || !ctx.store.c('landingPages').get(s.landingPageId)).map((s) => s.id);
        if (unlinked.length > 0) throw new ActionError('GUARD_FAILED', `Steps without a landing page: ${unlinked.join(', ')}`, { steps: unlinked });
      },
    }),

    customAction({
      id: 'M36.A10', name: 'Get funnel conversion metrics', kind: 'custom', risk: 'read',
      description: 'Per-step visits, conversions, step conversion rate and drop-off from the previous step, plus overall rate = goal-step (or last-step) conversions / first-step visits.',
      synonyms: ['funnel performance', 'where do people drop off', 'conversion rate of funnel'],
      needs: ['M36.A03'], entity: 'funnels',
      input: z.object({ id: z.string() }),
      output: z.object({
        id: z.string(), steps: z.array(z.object({ stepId: z.string(), name: z.string(), order: z.number(), visits: z.number(), conversions: z.number(), conversionRate: z.number(), dropOffFromPrevious: z.number().nullable() })),
        totalVisits: z.number(), overallConversionRate: z.number(),
      }),
      handler: (i, ctx) => {
        const f = assertRef(ctx.store, 'funnels', i.id);
        const sorted = [...f.steps].sort((a, b) => a.order - b.order);
        const rate = (n: number, d: number): number => (d === 0 ? 0 : Math.round((n / d) * 10000) / 10000);
        const steps = sorted.map((s, idx) => {
          const prev = sorted[idx - 1];
          return { stepId: s.id, name: s.name, order: s.order, visits: s.visits, conversions: s.conversions, conversionRate: rate(s.conversions, s.visits), dropOffFromPrevious: prev ? rate(prev.visits - s.visits, prev.visits) : null };
        });
        const goalStep = sorted.find((s) => s.id === f.goal?.stepId) ?? sorted[sorted.length - 1];
        const totalVisits = sorted[0]?.visits ?? 0;
        return { id: f.id, steps, totalVisits, overallConversionRate: rate(goalStep?.conversions ?? 0, totalVisits) };
      },
    }),
  ],
});
