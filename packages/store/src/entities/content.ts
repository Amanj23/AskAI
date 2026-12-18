import { z } from 'zod';
import { baseShape, iso, isoOrNull, rid, ridOrNull, seoMeta } from './common.ts';

export const websiteSchema = z.object({
  ...baseShape,
  name: z.string().min(1),
  domain: z.string(),
  status: z.enum(['draft', 'published', 'unpublished']),
  pages: z.array(z.object({ id: rid, title: z.string(), slug: z.string() })),
  homePageId: ridOrNull,
  navigation: z.array(z.object({ label: z.string(), pageId: rid })),
  seo: seoMeta,
});

export const funnelSchema = z.object({
  ...baseShape,
  name: z.string().min(1),
  status: z.enum(['draft', 'published']),
  steps: z.array(
    z.object({
      id: rid,
      name: z.string(),
      order: z.number().int().nonnegative(),
      landingPageId: ridOrNull,
      visits: z.number().int().nonnegative(),
      conversions: z.number().int().nonnegative(),
    }),
  ),
  goal: z.object({ type: z.enum(['form_submit', 'purchase', 'booking']), stepId: ridOrNull }).nullable(),
});

export const landingPageSchema = z.object({
  ...baseShape,
  name: z.string().min(1),
  slug: z.string(),
  status: z.enum(['draft', 'published', 'unpublished']),
  sections: z.array(
    z.object({ id: rid, order: z.number().int().nonnegative(), type: z.string(), content: z.string(), mediaId: ridOrNull }),
  ),
  formId: ridOrNull,
  seo: seoMeta,
});

export const blogPostSchema = z.object({
  ...baseShape,
  title: z.string().min(1),
  slug: z.string(),
  body: z.string(),
  authorId: ridOrNull,
  categories: z.array(z.string()),
  coverMediaId: ridOrNull,
  seo: seoMeta,
  status: z.enum(['draft', 'scheduled', 'published', 'unpublished']),
  scheduledAt: isoOrNull,
  publishedAt: isoOrNull,
});

export const mediaAssetSchema = z.object({
  ...baseShape,
  name: z.string().min(1),
  folder: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  altText: z.string(),
  url: z.string(),
  version: z.number().int().positive(),
  accessLinkExpiresAt: isoOrNull,
  uploadedAt: iso,
});
