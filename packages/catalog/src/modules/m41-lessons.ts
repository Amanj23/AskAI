/**
 * M41 Lessons. Catalog: "Manage lesson content and completion conditions."
 * Release rule (D-09): a lesson is "released" when releaseAt is null or <= now. Learners can only complete released, published lessons (M42.A08).
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import {
  defineModule, getAction, searchAction, createAction, patchAction, transitionAction,
  eq, inList, gte, lte, derived, assertRef,
} from '../factories/index.ts';
import { isReleased } from './_shared-e.ts';

const iso = z.string().describe('ISO-8601 date-time');
const status = z.enum(['draft', 'published', 'unpublished']);

export default defineModule({
  id: 'M41',
  key: 'lessons',
  name: 'Lessons',
  description: 'Manage lesson content and completion conditions.',
  entity: 'lessons',
  stateMachine: { draft: ['published'], published: ['unpublished'], unpublished: ['published'] },
  actions: [
    createAction({
      id: 'M41.A01', name: 'Create lesson',
      description: 'Create a draft lesson in a course, optionally inside a section. Lessons start unpublished with "view" completion criteria.',
      synonyms: ['add a lesson', 'new lesson', 'add lesson to course', 'write a lesson'],
      overlapGroup: 'create',
      useWhen: 'The thing to create is a lesson inside a course. For the course itself use M40; for blog posts use M38.',
      needs: ['M40.A03'],
      entity: 'lessons',
      input: z.object({
        courseId: z.string().describe('courses id'),
        sectionId: z.string().optional().describe('id of a section of that course'),
        title: z.string().min(1).max(200),
        content: z.string().max(50000).optional(),
        mediaIds: z.array(z.string()).max(50).optional().describe('mediaAssets ids'),
        order: z.number().int().min(0).optional().describe('position in the course; defaults to last'),
      }),
      refs: { courseId: 'courses', mediaIds: 'mediaAssets' },
      validate: (i, ctx) => {
        const course = assertRef(ctx.store, 'courses', i.courseId);
        if (course.archived) throw new ActionError('GUARD_FAILED', `Course ${course.id} is archived`);
        if (i.sectionId && !course.sections.some((s) => s.id === i.sectionId)) {
          throw new ActionError('VALIDATION', `Section ${i.sectionId} does not belong to course ${course.id}`);
        }
      },
      build: (i, ctx) => {
        const siblings = ctx.store.c('lessons').find((l) => l.courseId === i.courseId);
        return {
          courseId: i.courseId,
          sectionId: i.sectionId ?? null,
          title: i.title,
          content: i.content ?? '',
          order: i.order ?? (siblings.length === 0 ? 0 : Math.max(...siblings.map((l) => l.order)) + 1),
          mediaIds: [...new Set(i.mediaIds ?? [])],
          status: 'draft' as const,
          releaseAt: null,
          completionCriteria: { type: 'view' as const, minSeconds: null, passScore: null },
        };
      },
    }),

    getAction({
      id: 'M41.A02', name: 'Get lesson details',
      description: 'Fetch one lesson by id with its content, media, release schedule and completion criteria.',
      synonyms: ['show lesson', 'open lesson', 'lesson info'],
      overlapGroup: 'get',
      useWhen: 'You have a lesson id and want its full record.',
      entity: 'lessons',
    }),

    searchAction({
      id: 'M41.A03', name: 'Search lessons',
      description: 'Find lessons by text, course, section, status, or release state. "released" = no release date or a release date that has passed.',
      synonyms: ['list lessons', 'lessons in a course', 'unpublished lessons', 'scheduled lessons'],
      overlapGroup: 'search',
      useWhen: 'Looking for lessons. For enrolments use Search enrollments; for courses use M40.',
      needs: ['M40.A03'],
      entity: 'lessons',
      textFields: ['title', 'content'],
      filters: {
        courseId: eq('courseId', z.string()),
        sectionId: eq('sectionId', z.string()),
        status: eq('status', status),
        statuses: inList('status', z.array(status)),
        releaseFrom: gte('releaseAt', iso),
        releaseTo: lte('releaseAt', iso),
        released: derived(z.boolean().describe('true: release date empty or passed; false: still scheduled for the future'), (rec, value, ctx) => {
          const r = rec as { releaseAt: string | null };
          return isReleased(r.releaseAt, ctx.clock.now()) === value;
        }),
      },
      defaultSort: (a, b) => a.courseId.localeCompare(b.courseId) || a.order - b.order || a.id.localeCompare(b.id),
    }),

    patchAction({
      id: 'M41.A04', name: 'Update lesson content',
      description: "Replace a lesson's body content (and optionally its title).",
      synonyms: ['edit lesson', 'rewrite lesson text', 'change lesson body', 'rename lesson'],
      entity: 'lessons',
      input: z.object({ id: z.string(), content: z.string().max(50000), title: z.string().min(1).max(200).optional() }),
      apply: (_l, i) => ({ content: i.content, ...(i.title ? { title: i.title } : {}) }),
    }),

    patchAction({
      id: 'M41.A05', name: 'Attach lesson media',
      description: 'Add one or more media assets (video, PDF, image) to a lesson. Already attached assets are ignored.',
      synonyms: ['add video to lesson', 'attach file to lesson', 'link media to lesson'],
      needs: ['M39.A03'],
      kind: 'link',
      entity: 'lessons',
      input: z.object({ id: z.string(), mediaIds: z.array(z.string()).min(1).max(50).describe('mediaAssets ids') }),
      refs: { mediaIds: 'mediaAssets' },
      apply: (l, i) => ({ mediaIds: [...new Set([...l.mediaIds, ...i.mediaIds])] }),
    }),

    patchAction({
      id: 'M41.A06', name: 'Move lesson to course section',
      description: "Move a lesson into another section of its own course, optionally at a given position.",
      synonyms: ['change lesson section', 'move lesson', 'put lesson under module', 'reorder lesson into section'],
      overlapGroup: 'reorder',
      useWhen: 'Moving a lesson between sections of a course. For reordering whole sections use the course module.',
      entity: 'lessons',
      input: z.object({ id: z.string(), sectionId: z.string(), order: z.number().int().min(0).optional() }),
      guard: (l, i, ctx) => {
        const course = assertRef(ctx.store, 'courses', l.courseId);
        if (!course.sections.some((s) => s.id === i.sectionId)) {
          throw new ActionError('VALIDATION', `Section ${i.sectionId} does not belong to course ${course.id}`);
        }
        if (l.sectionId === i.sectionId && i.order === undefined) {
          throw new ActionError('CONFLICT', `Lesson ${l.id} is already in section ${i.sectionId}`);
        }
      },
      apply: (_l, i) => ({ sectionId: i.sectionId, ...(i.order !== undefined ? { order: i.order } : {}) }),
    }),

    patchAction({
      id: 'M41.A07', name: 'Set lesson release schedule',
      description: 'Drip-release a lesson: it becomes available to learners at releaseAt. Pass null to release immediately (clear the schedule).',
      synonyms: ['schedule lesson release', 'drip lesson', 'unlock lesson on', 'delay lesson'],
      entity: 'lessons',
      input: z.object({ id: z.string(), releaseAt: iso.nullable() }),
      guard: (_l, i) => {
        if (i.releaseAt !== null && Number.isNaN(Date.parse(i.releaseAt))) throw new ActionError('VALIDATION', `Invalid releaseAt "${i.releaseAt}"`);
      },
      apply: (_l, i) => ({ releaseAt: i.releaseAt }),
    }),

    patchAction({
      id: 'M41.A08', name: 'Set lesson completion criteria',
      description: 'Define how a learner completes a lesson: "view" (just open it), "time" (minimum seconds, required) or "quiz" (pass score 0-100, required).',
      synonyms: ['require quiz to complete lesson', 'set minimum watch time', 'change completion rule', 'completion condition'],
      entity: 'lessons',
      input: z.object({
        id: z.string(),
        type: z.enum(['view', 'quiz', 'time']),
        minSeconds: z.number().int().min(1).max(86400).optional(),
        passScore: z.number().int().min(0).max(100).optional(),
      }),
      guard: (_l, i) => {
        if (i.type === 'time' && i.minSeconds === undefined) throw new ActionError('VALIDATION', 'Completion type "time" requires minSeconds');
        if (i.type === 'quiz' && i.passScore === undefined) throw new ActionError('VALIDATION', 'Completion type "quiz" requires passScore');
      },
      apply: (_l, i) => ({
        completionCriteria: {
          type: i.type,
          minSeconds: i.type === 'time' ? i.minSeconds ?? null : null,
          passScore: i.type === 'quiz' ? i.passScore ?? null : null,
        },
      }),
    }),

    transitionAction({
      id: 'M41.A09', name: 'Publish lesson',
      description: 'Publish a draft or unpublished lesson so enrolled learners can complete it (subject to its release schedule). The lesson must have content.',
      synonyms: ['make lesson live', 'go live with lesson', 'release lesson'],
      overlapGroup: 'publish',
      useWhen: 'The thing to publish is a lesson. For blog posts, landing pages, listings or review responses use their own publish action.',
      entity: 'lessons', to: 'published', from: ['draft', 'unpublished'], risk: 'external', // D-12: visible to learners
      guard: (l, _i, ctx) => {
        if (l.content.trim() === '' && l.mediaIds.length === 0) throw new ActionError('GUARD_FAILED', `Lesson ${l.id} has no content or media to publish`);
        if (assertRef(ctx.store, 'courses', l.courseId).archived) throw new ActionError('GUARD_FAILED', `Course ${l.courseId} is archived`);
      },
    }),

    transitionAction({
      id: 'M41.A10', name: 'Unpublish lesson',
      description: 'Take a published lesson offline. It is kept as "unpublished" and no longer counts toward learner progress.',
      synonyms: ['hide lesson', 'take lesson offline', 'retire lesson', 'pull lesson'],
      overlapGroup: 'unpublish',
      useWhen: 'The thing to take offline is a lesson.',
      entity: 'lessons', to: 'unpublished', from: ['published'], risk: 'destructive',
    }),
  ],
});
