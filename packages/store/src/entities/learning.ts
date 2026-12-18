import { z } from 'zod';
import { baseShape, iso, isoOrNull, rid, ridOrNull } from './common.ts';

export const courseSchema = z.object({
  ...baseShape,
  title: z.string().min(1),
  description: z.string(),
  instructorId: ridOrNull,
  sections: z.array(z.object({ id: rid, title: z.string(), order: z.number().int().nonnegative() })),
  prerequisiteIds: z.array(rid),
  status: z.enum(['draft', 'published']),
  archived: z.boolean(),
});

export const lessonSchema = z.object({
  ...baseShape,
  courseId: rid,
  sectionId: ridOrNull,
  title: z.string().min(1),
  content: z.string(),
  order: z.number().int().nonnegative(),
  mediaIds: z.array(rid),
  status: z.enum(['draft', 'published', 'unpublished']),
  releaseAt: isoOrNull,
  completionCriteria: z.object({
    type: z.enum(['view', 'quiz', 'time']),
    minSeconds: z.number().int().nullable(),
    passScore: z.number().int().nullable(),
  }),
});

export const enrollmentSchema = z.object({
  ...baseShape,
  courseId: rid,
  contactId: rid,
  status: z.enum(['active', 'suspended', 'revoked', 'completed']),
  enrolledAt: iso,
  expiresAt: isoOrNull,
  completedLessonIds: z.array(rid),
  certificateIssuedAt: isoOrNull,
});

export const communitySchema = z.object({
  ...baseShape,
  name: z.string().min(1),
  description: z.string(),
  guidelines: z.string(),
  memberContactIds: z.array(rid),
});

export const communityChannelSchema = z.object({
  ...baseShape,
  communityId: rid,
  name: z.string().min(1),
  description: z.string(),
});

export const communityPostSchema = z.object({
  ...baseShape,
  communityId: rid,
  channelId: rid,
  authorContactId: rid,
  parentPostId: ridOrNull,
  title: z.string(),
  body: z.string(),
  pinned: z.boolean(),
  reported: z.boolean(),
  status: z.enum(['visible', 'removed']),
});

export const membershipPlanSchema = z.object({
  ...baseShape,
  name: z.string().min(1),
  description: z.string(),
  entitlements: z.array(z.object({ type: z.enum(['course', 'community', 'product']), refId: rid })),
  priceId: ridOrNull,
});

export const membershipSchema = z.object({
  ...baseShape,
  planId: rid,
  contactId: rid,
  status: z.enum(['active', 'expired', 'revoked']),
  startsAt: iso,
  expiresAt: isoOrNull,
});
