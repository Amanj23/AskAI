/**
 * M37 Landing Pages. Catalog: "Build and publish individual conversion pages."
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import { defineModule, getAction, searchAction, createAction, patchAction, transitionAction, eq, contains, derived } from '../factories/index.ts';
import { seoInput, nextSubId, assertPermutation, slugify } from './_shared-d.ts';

const status = z.enum(['draft', 'published', 'unpublished']);
const reindex = <T extends { order: number }>(s: T[]): T[] => s.map((x, i) => ({ ...x, order: i }));

export default defineModule({
  id: 'M37',
  key: 'landing_pages',
  name: 'Landing Pages',
  description: 'Build and publish individual conversion pages.',
  entity: 'landingPages',
  stateMachine: { draft: ['published'], published: ['unpublished'], unpublished: ['published'] },
  actions: [
    createAction({
      id: 'M37.A01', name: 'Create landing page',
      description: 'Create a draft landing page with a name and unique slug (defaults to the slugified name), optionally with a form attached.',
      synonyms: ['new landing page', 'build a campaign page', 'make a sign-up page'],
      overlapGroup: 'create', useWhen: 'Creating a single conversion page. For a multi-page site use Create website.',
      needs: ['M18.A03'], entity: 'landingPages',
      input: z.object({ name: z.string().min(1).max(120), slug: z.string().min(1).max(80).optional(), formId: z.string().optional() }),
      refs: { formId: 'forms' },
      validate: (i, ctx) => {
        const slug = slugify(i.slug ?? i.name);
        if (!slug) throw new ActionError('VALIDATION', 'Slug is empty after normalisation');
        if (ctx.store.c('landingPages').count((p) => p.slug === slug) > 0) throw new ActionError('CONFLICT', `Slug "${slug}" is already used by another landing page`);
      },
      build: (i) => ({
        name: i.name, slug: slugify(i.slug ?? i.name), status: 'draft' as const, sections: [], formId: i.formId ?? null,
        seo: { title: i.name, description: '', keywords: [] },
      }),
    }),

    getAction({
      id: 'M37.A02', name: 'Get landing page',
      description: 'Fetch one landing page with sections, form, SEO and status.',
      synonyms: ['show landing page', 'open page', 'page details'],
      overlapGroup: 'get', useWhen: 'The record is a landing page.', needs: ['M37.A03'], entity: 'landingPages',
    }),

    searchAction({
      id: 'M37.A03', name: 'Search landing pages',
      description: 'Find landing pages by name, slug, status or attached form; hasForm filters on whether a form is attached.',
      synonyms: ['list landing pages', 'which pages are live', 'pages without a form'],
      overlapGroup: 'search', useWhen: 'Looking for landing pages.', entity: 'landingPages', textFields: ['name', 'slug'],
      filters: {
        status: eq('status', status), slug: contains('slug', z.string()), formId: eq('formId', z.string()),
        hasForm: derived(z.boolean(), (r, v) => (r.formId !== null) === v),
      },
      defaultSort: (a, b) => a.name.localeCompare(b.name),
    }),

    patchAction({
      id: 'M37.A04', name: 'Update page content',
      description: 'Edit a landing page: rename it and/or replace the content text of one section (give sectionId + content).',
      synonyms: ['edit page copy', 'change headline text', 'rewrite section'],
      entity: 'landingPages',
      input: z.object({ id: z.string(), name: z.string().min(1).max(120).optional(), sectionId: z.string().optional(), content: z.string().max(10000).optional() }),
      guard: (p, i) => {
        if (i.name === undefined && i.content === undefined) throw new ActionError('VALIDATION', 'Provide name and/or sectionId + content');
        if ((i.sectionId === undefined) !== (i.content === undefined)) throw new ActionError('VALIDATION', 'sectionId and content must be given together');
        if (i.sectionId !== undefined && !p.sections.some((s) => s.id === i.sectionId)) throw new ActionError('NOT_FOUND', `Section ${i.sectionId} is not on page ${p.id}`);
      },
      apply: (p, i) => ({
        ...(i.name !== undefined ? { name: i.name } : {}),
        ...(i.sectionId !== undefined ? { sections: p.sections.map((s) => (s.id === i.sectionId ? { ...s, content: i.content ?? s.content } : s)) } : {}),
      }),
    }),

    patchAction({
      id: 'M37.A05', name: 'Add page section',
      description: 'Add a section (hero, benefits, cta, ...) with text content and optional media asset to a landing page, appended or at a 0-based position.',
      synonyms: ['new block on page', 'add hero section', 'append content block'],
      needs: ['M39.A03'], entity: 'landingPages',
      input: z.object({ id: z.string(), type: z.string().min(1).max(40), content: z.string().max(10000), mediaId: z.string().optional(), position: z.number().int().min(0).optional() }),
      refs: { mediaId: 'mediaAssets' },
      guard: (p, i) => { if (i.position !== undefined && i.position > p.sections.length) throw new ActionError('VALIDATION', `position must be 0..${p.sections.length}`); },
      apply: (p, i) => {
        const sections = [...p.sections].sort((a, b) => a.order - b.order);
        sections.splice(i.position ?? sections.length, 0, { id: nextSubId('sec', p.sections.map((s) => s.id)), order: 0, type: i.type, content: i.content, mediaId: i.mediaId ?? null });
        return { sections: reindex(sections) };
      },
    }),

    patchAction({
      id: 'M37.A06', name: 'Reorder page sections',
      description: 'Set the order of a landing page\'s sections. sectionIds must be a permutation of the existing section ids.',
      synonyms: ['rearrange sections', 'move block up', 'change section order'],
      overlapGroup: 'reorder', useWhen: 'Reordering sections on a landing page.', entity: 'landingPages',
      input: z.object({ id: z.string(), sectionIds: z.array(z.string()).min(1) }),
      guard: (p, i) => assertPermutation(p.sections.map((s) => s.id), i.sectionIds, 'section'),
      apply: (p, i) => ({ sections: i.sectionIds.map((sid, idx) => ({ ...p.sections.find((s) => s.id === sid)!, order: idx })) }),
    }),

    patchAction({
      id: 'M37.A07', name: 'Attach form to page',
      description: 'Attach an existing form to a landing page (replaces any form already attached).',
      synonyms: ['put form on page', 'embed sign-up form', 'connect form'],
      kind: 'link', needs: ['M18.A03'], entity: 'landingPages',
      input: z.object({ id: z.string(), formId: z.string() }),
      refs: { formId: 'forms' },
      apply: (_p, i) => ({ formId: i.formId }),
    }),

    patchAction({
      id: 'M37.A08', name: 'Set page SEO metadata',
      description: 'Set the SEO title, description and keywords of a landing page.',
      synonyms: ['page meta tags', 'edit SEO title', 'set meta description'],
      entity: 'landingPages',
      input: z.object({ id: z.string(), seo: seoInput }),
      apply: (_p, i) => ({ seo: i.seo }),
    }),

    transitionAction({
      id: 'M37.A09', name: 'Publish landing page',
      description: 'Make a landing page live. Requires at least one section.',
      synonyms: ['go live with page', 'launch landing page', 'put page online'],
      overlapGroup: 'publish', useWhen: 'The record is a landing page.',
      entity: 'landingPages', to: 'published', from: ['draft', 'unpublished'], risk: 'external',
      guard: (p) => { if (p.sections.length === 0) throw new ActionError('GUARD_FAILED', `Landing page ${p.id} has no sections`); },
    }),

    transitionAction({
      id: 'M37.A10', name: 'Unpublish landing page',
      description: 'Take a live landing page offline; it can be republished later.',
      synonyms: ['take page down', 'hide landing page', 'pull page offline'],
      overlapGroup: 'unpublish', useWhen: 'The record is a landing page.',
      entity: 'landingPages', to: 'unpublished', from: ['published'], risk: 'destructive',
    }),
  ],
});
