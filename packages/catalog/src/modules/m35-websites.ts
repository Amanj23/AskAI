/**
 * M35 Websites. Catalog: "Manage sites and their page collections."
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import { defineModule, getAction, searchAction, createAction, patchAction, transitionAction, eq, contains } from '../factories/index.ts';
import { seoInput, nextSubId, slugify } from './_shared-d.ts';

const status = z.enum(['draft', 'published', 'unpublished']);

export default defineModule({
  id: 'M35',
  key: 'websites',
  name: 'Websites',
  description: 'Manage sites and their page collections.',
  entity: 'websites',
  stateMachine: { draft: ['published'], published: ['unpublished'], unpublished: ['published'] },
  actions: [
    createAction({
      id: 'M35.A01', name: 'Create website',
      description: 'Create a draft website with a name and domain. Add pages and a home page before publishing.',
      synonyms: ['new site', 'set up a website', 'start a microsite', 'add a domain site'],
      overlapGroup: 'create', useWhen: 'Creating a whole site. For a single page use Create landing page; for an article use Create blog post.',
      entity: 'websites',
      input: z.object({ name: z.string().min(1).max(120), domain: z.string().min(3).max(200).regex(/^[a-z0-9.-]+$/i, 'domain only, no scheme or path') }),
      validate: (i, ctx) => {
        if (ctx.store.c('websites').count((w) => w.domain.toLowerCase() === i.domain.toLowerCase()) > 0) throw new ActionError('CONFLICT', `Domain ${i.domain} is already used by another website`);
      },
      build: (i) => ({
        name: i.name, domain: i.domain.toLowerCase(), status: 'draft' as const, pages: [], homePageId: null, navigation: [],
        seo: { title: i.name, description: '', keywords: [] },
      }),
    }),

    getAction({
      id: 'M35.A02', name: 'Get website settings',
      description: 'Fetch one website with domain, status, pages, home page, navigation and SEO defaults.',
      synonyms: ['show site', 'website details', 'site config'],
      overlapGroup: 'get', useWhen: 'The record is a website.', needs: ['M35.A03'], entity: 'websites',
    }),

    searchAction({
      id: 'M35.A03', name: 'List websites',
      description: 'List websites, filtered by name, domain or status.',
      synonyms: ['show my sites', 'which websites are live', 'search websites'],
      overlapGroup: 'search', useWhen: 'Browsing websites.', entity: 'websites', textFields: ['name', 'domain'],
      filters: { status: eq('status', status), domain: contains('domain', z.string()) },
      defaultSort: (a, b) => a.name.localeCompare(b.name),
    }),

    patchAction({
      id: 'M35.A04', name: 'Rename website',
      description: 'Change the display name of a website (the domain is unchanged).',
      synonyms: ['change site name', 'call the site', 'retitle website'],
      overlapGroup: 'rename', useWhen: 'The record is a website.', entity: 'websites',
      input: z.object({ id: z.string(), name: z.string().min(1).max(120) }),
      apply: (_w, i) => ({ name: i.name }),
    }),

    patchAction({
      id: 'M35.A05', name: 'Add website page',
      description: 'Add a page (title and unique slug within the site) to a website. The first page added becomes the home page.',
      synonyms: ['new page on site', 'add an about page', 'create site page'],
      entity: 'websites',
      input: z.object({ id: z.string(), title: z.string().min(1).max(120), slug: z.string().min(1).max(80).optional() }),
      guard: (w, i) => {
        const slug = slugify(i.slug ?? i.title);
        if (!slug) throw new ActionError('VALIDATION', 'Slug is empty after normalisation');
        if (w.pages.some((p) => p.slug === slug)) throw new ActionError('CONFLICT', `Slug "${slug}" already exists on website ${w.id}`);
      },
      apply: (w, i) => {
        const page = { id: nextSubId(`pg_${w.id}`, w.pages.map((p) => p.id)), title: i.title, slug: slugify(i.slug ?? i.title) };
        return { pages: [...w.pages, page], ...(w.homePageId === null ? { homePageId: page.id } : {}) };
      },
    }),

    patchAction({
      id: 'M35.A06', name: 'Set website home page',
      description: 'Choose which of the site\'s pages is the home page.',
      synonyms: ['make this the homepage', 'landing page of site', 'change home page'],
      entity: 'websites',
      input: z.object({ id: z.string(), pageId: z.string() }),
      guard: (w, i) => { if (!w.pages.some((p) => p.id === i.pageId)) throw new ActionError('VALIDATION', `Page ${i.pageId} is not on website ${w.id}`); },
      apply: (_w, i) => ({ homePageId: i.pageId }),
    }),

    patchAction({
      id: 'M35.A07', name: 'Update site navigation',
      description: 'Replace the navigation menu with an ordered list of {label, pageId}; every pageId must be a page of this site.',
      synonyms: ['edit menu', 'change nav bar', 'reorder site menu'],
      entity: 'websites',
      input: z.object({ id: z.string(), navigation: z.array(z.object({ label: z.string().min(1).max(60), pageId: z.string() })).max(30) }),
      guard: (w, i) => {
        const bad = i.navigation.filter((n) => !w.pages.some((p) => p.id === n.pageId));
        if (bad.length > 0) throw new ActionError('VALIDATION', `Navigation points to pages not on this site: ${bad.map((b) => b.pageId).join(', ')}`);
      },
      apply: (_w, i) => ({ navigation: i.navigation }),
    }),

    patchAction({
      id: 'M35.A08', name: 'Set site SEO defaults',
      description: 'Set the default SEO title, description and keywords for a website.',
      synonyms: ['site meta tags', 'default SEO', 'search engine settings for site'],
      entity: 'websites',
      input: z.object({ id: z.string(), seo: seoInput }),
      apply: (_w, i) => ({ seo: i.seo }),
    }),

    transitionAction({
      id: 'M35.A09', name: 'Publish website',
      description: 'Make a website live. Requires a home page that is one of its pages.',
      synonyms: ['go live with site', 'launch website', 'put site online'],
      overlapGroup: 'publish', useWhen: 'The record is a whole website.',
      entity: 'websites', to: 'published', from: ['draft', 'unpublished'], risk: 'external',
      guard: (w) => {
        if (!w.homePageId || !w.pages.some((p) => p.id === w.homePageId)) throw new ActionError('GUARD_FAILED', `Website ${w.id} needs a home page before publishing`);
      },
    }),

    transitionAction({
      id: 'M35.A10', name: 'Unpublish website',
      description: 'Take a live website offline. Content is kept and it can be republished.',
      synonyms: ['take site down', 'put site offline', 'hide website'],
      overlapGroup: 'unpublish', useWhen: 'The record is a whole website.',
      entity: 'websites', to: 'unpublished', from: ['published'], risk: 'destructive',
    }),
  ],
});
