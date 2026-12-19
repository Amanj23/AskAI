/**
 * M38 Blogs. Catalog: "Manage articles and editorial publishing."
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import { defineModule, getAction, searchAction, createAction, patchAction, transitionAction, eq, inList, gte, lte, contains, derived } from '../factories/index.ts';
import { iso, seoInput, slugify } from './_shared-d.ts';

const status = z.enum(['draft', 'scheduled', 'published', 'unpublished']);

export default defineModule({
  id: 'M38',
  key: 'blogs',
  name: 'Blogs',
  description: 'Manage articles and editorial publishing.',
  entity: 'blogPosts',
  stateMachine: { draft: ['scheduled', 'published'], scheduled: ['published', 'draft'], published: ['unpublished'], unpublished: ['scheduled', 'published'] },
  actions: [
    createAction({
      id: 'M38.A01', name: 'Create blog post',
      description: 'Create a draft blog post with title, body, optional author, categories and cover image. Slug defaults to the slugified title and must be unique.',
      synonyms: ['write an article', 'new post', 'draft a blog', 'start a blog entry'],
      overlapGroup: 'create', useWhen: 'Creating an article. For a conversion page use Create landing page.',
      needs: ['M48.A03', 'M39.A03'], entity: 'blogPosts',
      input: z.object({
        title: z.string().min(1).max(200), body: z.string().max(100000).default(''), slug: z.string().max(120).optional(),
        authorId: z.string().optional(), categories: z.array(z.string().max(60)).max(10).optional(), coverMediaId: z.string().optional(),
      }),
      refs: { authorId: 'users', coverMediaId: 'mediaAssets' },
      validate: (i, ctx) => {
        const slug = slugify(i.slug ?? i.title);
        if (!slug) throw new ActionError('VALIDATION', 'Slug is empty after normalisation');
        if (ctx.store.c('blogPosts').count((p) => p.slug === slug) > 0) throw new ActionError('CONFLICT', `Slug "${slug}" is already used by another post`);
        if (i.authorId && ctx.store.c('users').require(i.authorId).status === 'deactivated') throw new ActionError('GUARD_FAILED', 'Author is deactivated');
      },
      build: (i) => ({
        title: i.title, slug: slugify(i.slug ?? i.title), body: i.body, authorId: i.authorId ?? null, categories: [...new Set(i.categories ?? [])],
        coverMediaId: i.coverMediaId ?? null, seo: { title: i.title, description: '', keywords: [] }, status: 'draft' as const, scheduledAt: null, publishedAt: null,
      }),
    }),

    getAction({
      id: 'M38.A02', name: 'Get blog post',
      description: 'Fetch one blog post with body, author, categories, SEO, status and schedule.',
      synonyms: ['show post', 'open article', 'post details'],
      overlapGroup: 'get', useWhen: 'The record is a blog post.', needs: ['M38.A03'], entity: 'blogPosts',
    }),

    searchAction({
      id: 'M38.A03', name: 'Search blog posts',
      description: 'Find posts by title/body text, status, author, category, slug, or scheduled/published window.',
      synonyms: ['list articles', 'find posts', 'scheduled posts', 'posts by author'],
      overlapGroup: 'search', useWhen: 'Looking for blog posts.', entity: 'blogPosts', textFields: ['title', 'body'],
      filters: {
        status: eq('status', status), statuses: inList('status', z.array(status)), authorId: eq('authorId', z.string()),
        category: derived(z.string(), (r, c) => (r.categories as string[]).some((x) => x.toLowerCase() === c.toLowerCase())),
        slug: contains('slug', z.string()),
        scheduledFrom: gte('scheduledAt', iso), scheduledTo: lte('scheduledAt', iso),
        publishedFrom: gte('publishedAt', iso), publishedTo: lte('publishedAt', iso),
      },
      defaultSort: (a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id),
    }),

    patchAction({
      id: 'M38.A04', name: 'Update blog post',
      description: 'Edit the title, body, slug or cover image of a post. Status is unchanged.',
      synonyms: ['edit article', 'change post text', 'rewrite blog', 'set cover image'],
      entity: 'blogPosts',
      input: z.object({ id: z.string(), title: z.string().min(1).max(200).optional(), body: z.string().max(100000).optional(), slug: z.string().min(1).max(120).optional(), coverMediaId: z.string().nullable().optional() }),
      guard: (p, i, ctx) => {
        if (i.title === undefined && i.body === undefined && i.slug === undefined && i.coverMediaId === undefined) throw new ActionError('VALIDATION', 'Nothing to update');
        if (i.slug !== undefined) {
          const s = slugify(i.slug);
          if (!s) throw new ActionError('VALIDATION', 'Slug is empty after normalisation');
          if (ctx.store.c('blogPosts').count((x) => x.id !== p.id && x.slug === s) > 0) throw new ActionError('CONFLICT', `Slug "${s}" is already used`);
        }
        if (i.coverMediaId) ctx.store.c('mediaAssets').require(i.coverMediaId);
      },
      apply: (_p, i) => ({
        ...(i.title !== undefined ? { title: i.title } : {}), ...(i.body !== undefined ? { body: i.body } : {}),
        ...(i.slug !== undefined ? { slug: slugify(i.slug) } : {}), ...(i.coverMediaId !== undefined ? { coverMediaId: i.coverMediaId } : {}),
      }),
    }),

    patchAction({
      id: 'M38.A05', name: 'Assign post author',
      description: 'Set which user authored a blog post. The author must not be deactivated.',
      synonyms: ['change author', 'credit post to', 'set byline'],
      overlapGroup: 'assign_owner', useWhen: 'The record is a blog post (author, not owner).',
      kind: 'link', needs: ['M48.A03'], entity: 'blogPosts',
      input: z.object({ id: z.string(), authorId: z.string() }),
      refs: { authorId: 'users' },
      guard: (_p, i, ctx) => { if (ctx.store.c('users').require(i.authorId).status === 'deactivated') throw new ActionError('GUARD_FAILED', 'Author is deactivated'); },
      apply: (_p, i) => ({ authorId: i.authorId }),
    }),

    patchAction({
      id: 'M38.A06', name: 'Set post categories',
      description: 'Replace the categories of a blog post (duplicates removed, case-insensitive).',
      synonyms: ['tag post with category', 'file under', 'change topics'],
      entity: 'blogPosts',
      input: z.object({ id: z.string(), categories: z.array(z.string().min(1).max(60)).max(10) }),
      apply: (_p, i) => {
        const seen = new Set<string>();
        return { categories: i.categories.filter((c) => { const k = c.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; }) };
      },
    }),

    patchAction({
      id: 'M38.A07', name: 'Set post SEO metadata',
      description: 'Set the SEO title, description and keywords of a blog post.',
      synonyms: ['post meta description', 'article SEO', 'edit meta title'],
      entity: 'blogPosts',
      input: z.object({ id: z.string(), seo: seoInput }),
      apply: (_p, i) => ({ seo: i.seo }),
    }),

    patchAction({
      id: 'M38.A08', name: 'Schedule post publication',
      description: 'Schedule a draft, scheduled or unpublished post to go live at a future time (must be after now). Calling it again on a scheduled post reschedules it. Published posts cannot be scheduled.',
      synonyms: ['publish later', 'queue the post for', 'set go-live time', 'schedule article'],
      overlapGroup: 'schedule', useWhen: 'A blog post should publish at a future time. For messages use the email/SMS schedule actions.',
      kind: 'transition', risk: 'external', entity: 'blogPosts',
      input: z.object({ id: z.string(), scheduledAt: iso }),
      guard: (p, i, ctx) => {
        if (p.status === 'published') throw new ActionError('INVALID_TRANSITION', `Post ${p.id} is already published`);
        if (Date.parse(i.scheduledAt) <= ctx.clock.now().getTime()) throw new ActionError('VALIDATION', 'scheduledAt must be in the future');
        if (!p.title.trim() || !p.body.trim()) throw new ActionError('GUARD_FAILED', `Post ${p.id} needs a title and body before it can be scheduled`);
      },
      apply: (_p, i) => ({ status: 'scheduled' as const, scheduledAt: i.scheduledAt }),
    }),

    transitionAction({
      id: 'M38.A09', name: 'Publish post',
      description: 'Publish a post now. Needs a non-empty title and body. Clears any schedule.',
      synonyms: ['go live with article', 'post it now', 'release blog post'],
      overlapGroup: 'publish', useWhen: 'The record is a blog post.',
      entity: 'blogPosts', to: 'published', from: ['draft', 'scheduled', 'unpublished'], risk: 'external',
      guard: (p) => { if (!p.title.trim() || !p.body.trim()) throw new ActionError('GUARD_FAILED', `Post ${p.id} needs a title and body before publishing`); },
      extra: (_p, _i, ctx) => ({ publishedAt: ctx.clock.now().toISOString(), scheduledAt: null }),
    }),

    transitionAction({
      id: 'M38.A10', name: 'Unpublish post',
      description: 'Take a published post offline; content is kept.',
      synonyms: ['take article down', 'hide post', 'pull blog post'],
      overlapGroup: 'unpublish', useWhen: 'The record is a blog post.',
      entity: 'blogPosts', to: 'unpublished', from: ['published'], risk: 'destructive',
    }),
  ],
});
