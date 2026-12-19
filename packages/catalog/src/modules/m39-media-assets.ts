/**
 * M39 Media Assets. Catalog: "Store and organize images and downloadable files."
 * "Referenced" means the asset id appears in a landing page section / blog cover / website / lesson / product / course record (D-09).
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ActionError } from '@askai/core';
import type { HandlerContext } from '@askai/core';
import type { Store } from '@askai/store';
import { defineModule, getAction, searchAction, createAction, patchAction, customAction, assertRef, eq, contains, derived } from '../factories/index.ts';

type Ctx = HandlerContext<Store>;
interface Ref { entity: string; id: string; label: string; field: string }

const CDN = 'https://cdn.acme-demo.test';

/** Finds the path of every string value equal to / containing the asset id in a record. */
function findPaths(value: unknown, assetId: string, path: string, out: string[]): void {
  if (typeof value === 'string') {
    if (value === assetId || new RegExp(`(^|[^A-Za-z0-9_])${assetId}($|[^A-Za-z0-9_])`).test(value)) out.push(path);
  } else if (Array.isArray(value)) value.forEach((v, i) => findPaths(v, assetId, `${path}[${i}]`, out));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) if (k !== 'id' || path !== '') findPaths(v, assetId, path ? `${path}.${k}` : k, out);
}

export function referencesOf(ctx: Ctx, assetId: string): Ref[] {
  const out: Ref[] = [];
  const scan = (entity: 'landingPages' | 'blogPosts' | 'websites' | 'lessons' | 'products' | 'courses', label: (r: { id: string }) => string): void => {
    for (const rec of ctx.store.c(entity).all()) {
      const paths: string[] = [];
      for (const [k, v] of Object.entries(rec)) if (k !== 'id') findPaths(v, assetId, k, paths);
      for (const field of paths) out.push({ entity, id: rec.id, label: label(rec), field });
    }
  };
  scan('landingPages', (r) => (r as { name?: string }).name ?? r.id);
  scan('blogPosts', (r) => (r as { title?: string }).title ?? r.id);
  scan('websites', (r) => (r as { name?: string }).name ?? r.id);
  scan('lessons', (r) => (r as { title?: string }).title ?? r.id);
  scan('products', (r) => (r as { name?: string }).name ?? r.id);
  scan('courses', (r) => (r as { title?: string }).title ?? r.id);
  return out;
}

const nameIn = z.string().min(1).max(200).regex(/^[^/\\]+$/, 'file name only, no slashes');
const folderIn = z.string().min(1).max(120);
const dupGuard = (ctx: Ctx, name: string, folder: string, exceptId?: string): void => {
  if (ctx.store.c('mediaAssets').count((m) => m.id !== exceptId && m.folder === folder && m.name.toLowerCase() === name.toLowerCase()) > 0) {
    throw new ActionError('CONFLICT', `An asset named "${name}" already exists in folder "${folder}"`);
  }
};

export default defineModule({
  id: 'M39',
  key: 'media_assets',
  name: 'Media Assets',
  description: 'Store and organize images and downloadable files.',
  entity: 'mediaAssets',
  actions: [
    createAction({
      id: 'M39.A01', name: 'Upload media asset',
      description: 'Register a simulated file upload (name, folder, MIME type, size, alt text). No bytes are transferred; a CDN url is generated. Names are unique per folder.',
      synonyms: ['add an image', 'upload a file', 'store a pdf', 'add to media library'],
      overlapGroup: 'create', useWhen: 'Adding a file to the media library.', entity: 'mediaAssets',
      input: z.object({ name: nameIn, folder: folderIn.default('uploads'), mimeType: z.string().regex(/^[a-z]+\/[a-z0-9.+-]+$/i), sizeBytes: z.number().int().nonnegative().max(2_000_000_000), altText: z.string().max(300).optional() }),
      validate: (i, ctx) => dupGuard(ctx, i.name, i.folder),
      build: (i, ctx) => ({
        name: i.name, folder: i.folder, mimeType: i.mimeType, sizeBytes: i.sizeBytes, altText: i.altText ?? '',
        url: `${CDN}/${encodeURIComponent(i.folder)}/${encodeURIComponent(i.name)}`, version: 1, accessLinkExpiresAt: null, uploadedAt: ctx.clock.now().toISOString(),
      }),
    }),

    getAction({
      id: 'M39.A02', name: 'Get asset metadata',
      description: 'Fetch one media asset: name, folder, type, size, alt text, url, version.',
      synonyms: ['show file', 'asset info', 'file details'],
      overlapGroup: 'get', useWhen: 'The record is a media asset.', needs: ['M39.A03'], entity: 'mediaAssets',
    }),

    searchAction({
      id: 'M39.A03', name: 'Search media assets',
      description: 'Find assets by name, folder, MIME type (exact or family like image/) or missing alt text.',
      synonyms: ['find images', 'files in folder', 'list media', 'assets without alt text'],
      overlapGroup: 'search', useWhen: 'Looking for media files.', entity: 'mediaAssets', textFields: ['name', 'altText'],
      filters: {
        folder: eq('folder', z.string()), mimeType: eq('mimeType', z.string()),
        mimeFamily: derived(z.string().describe('e.g. image, video, application'), (r, v) => String(r.mimeType).startsWith(`${v.replace(/\/$/, '')}/`)),
        name: contains('name', z.string()),
        missingAltText: derived(z.boolean(), (r, v) => (String(r.altText).trim() === '') === v),
      },
      defaultSort: (a, b) => a.folder.localeCompare(b.folder) || a.name.localeCompare(b.name),
    }),

    patchAction({
      id: 'M39.A04', name: 'Rename media asset',
      description: 'Change the file name of an asset (unique within its folder). The CDN url is unchanged.',
      synonyms: ['rename file', 'change asset name', 'call this file'],
      overlapGroup: 'rename', useWhen: 'The record is a media asset.', entity: 'mediaAssets',
      input: z.object({ id: z.string(), name: nameIn }),
      guard: (m, i, ctx) => dupGuard(ctx, i.name, m.folder, m.id),
      apply: (_m, i) => ({ name: i.name }),
    }),

    patchAction({
      id: 'M39.A05', name: 'Set asset alt text',
      description: 'Set the accessibility alt text of an asset.',
      synonyms: ['describe image', 'add alt text', 'accessibility caption'],
      entity: 'mediaAssets',
      input: z.object({ id: z.string(), altText: z.string().max(300) }),
      apply: (_m, i) => ({ altText: i.altText }),
    }),

    patchAction({
      id: 'M39.A06', name: 'Move asset to folder',
      description: 'Move an asset to another folder (created implicitly). Fails if the target folder already has a file with that name.',
      synonyms: ['file this under', 'relocate asset', 'put in folder'],
      entity: 'mediaAssets',
      input: z.object({ id: z.string(), folder: folderIn }),
      guard: (m, i, ctx) => dupGuard(ctx, m.name, i.folder, m.id),
      apply: (_m, i) => ({ folder: i.folder }),
    }),

    patchAction({
      id: 'M39.A07', name: 'Replace asset file',
      description: 'Replace the underlying file of an asset (simulated): new size, same MIME family, version +1. References keep pointing at the asset id.',
      synonyms: ['upload new version', 'swap the file', 'overwrite asset'],
      entity: 'mediaAssets',
      input: z.object({ id: z.string(), sizeBytes: z.number().int().nonnegative().max(2_000_000_000), mimeType: z.string().optional() }),
      guard: (m, i) => {
        if (i.mimeType && i.mimeType.split('/')[0] !== m.mimeType.split('/')[0]) throw new ActionError('GUARD_FAILED', `Replacement must stay in the ${m.mimeType.split('/')[0]} family (was ${m.mimeType})`);
      },
      apply: (m, i) => ({ sizeBytes: i.sizeBytes, version: m.version + 1, ...(i.mimeType ? { mimeType: i.mimeType } : {}) }),
    }),

    customAction({
      id: 'M39.A08', name: 'List asset references', kind: 'custom', risk: 'read',
      description: 'List where an asset is used: landing page sections, blog posts, websites, lessons, products and courses that contain its id.',
      synonyms: ['where is this image used', 'what uses this file', 'asset usage'],
      needs: ['M39.A03'], entity: 'mediaAssets',
      input: z.object({ id: z.string() }),
      output: z.object({ assetId: z.string(), count: z.number(), references: z.array(z.object({ entity: z.string(), id: z.string(), label: z.string(), field: z.string() })) }),
      handler: (i, ctx) => {
        assertRef(ctx.store, 'mediaAssets', i.id);
        const references = referencesOf(ctx, i.id);
        return { assetId: i.id, count: references.length, references };
      },
    }),

    customAction({
      id: 'M39.A09', name: 'Generate asset access link', kind: 'custom', risk: 'external',
      description: 'Create a time-limited signed download link for an asset (simulated, deterministic for the same asset, version and expiry). Expiry is measured from the current time.',
      synonyms: ['share file link', 'temporary download url', 'signed url for asset', 'give someone access to file'],
      needs: ['M39.A03'], entity: 'mediaAssets', idempotent: true,
      input: z.object({ id: z.string(), expiresInMinutes: z.number().int().min(1).max(10080).default(60) }),
      output: z.object({ id: z.string(), url: z.string(), expiresAt: z.string() }),
      handler: (i, ctx) => {
        const m = assertRef(ctx.store, 'mediaAssets', i.id);
        const expiresAt = new Date(ctx.clock.now().getTime() + i.expiresInMinutes * 60_000).toISOString();
        const sig = createHash('sha256').update(`${m.id}|${m.version}|${expiresAt}`).digest('hex').slice(0, 32);
        ctx.store.c('mediaAssets').update(m.id, { accessLinkExpiresAt: expiresAt });
        return { id: m.id, url: `${m.url}?expires=${encodeURIComponent(expiresAt)}&sig=${sig}`, expiresAt };
      },
    }),

    customAction({
      id: 'M39.A10', name: 'Delete unreferenced asset', kind: 'custom', risk: 'destructive',
      description: 'Permanently delete an asset, only if nothing references it. Fails with GUARD_FAILED listing the referencing records otherwise.',
      synonyms: ['remove unused file', 'delete image', 'clean up asset', 'purge media'],
      overlapGroup: 'delete', useWhen: 'The record is a media asset that is no longer used.',
      needs: ['M39.A08'], entity: 'mediaAssets',
      input: z.object({ id: z.string() }),
      output: z.object({ id: z.string(), deleted: z.literal(true), name: z.string() }),
      handler: (i, ctx) => {
        const m = assertRef(ctx.store, 'mediaAssets', i.id);
        const refs = referencesOf(ctx, m.id);
        if (refs.length > 0) {
          throw new ActionError('GUARD_FAILED', `Asset ${m.id} is used by ${refs.length} place(s): ${refs.slice(0, 5).map((r) => `${r.entity} ${r.id}`).join(', ')}`, { references: refs.slice(0, 20) });
        }
        ctx.store.c('mediaAssets').delete(m.id);
        return { id: m.id, deleted: true as const, name: m.name };
      },
    }),
  ],
});
