/**
 * M42 Enrollments. Catalog: "Manage learner access and learning progress."
 * Definitions (D-09): progress = completed / total published lessons of the course;
 * an enrollment is "usable" when status is active and expiresAt is empty or in the future.
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import { ENTITIES } from '@askai/store';
import {
  defineModule, getAction, searchAction, createAction, patchAction, transitionAction, customAction,
  eq, inList, gte, lte, derived, assertRef,
} from '../factories/index.ts';
import { enrollmentProgress, isExpired, isReleased } from './_shared-e.ts';

const iso = z.string().describe('ISO-8601 date-time');
const status = z.enum(['active', 'suspended', 'revoked', 'completed']);
const progressShape = z.object({
  completed: z.number(), total: z.number(), percent: z.number(), remainingLessonIds: z.array(z.string()),
});

export default defineModule({
  id: 'M42',
  key: 'enrollments',
  name: 'Enrollments',
  description: 'Manage learner access and learning progress.',
  entity: 'enrollments',
  stateMachine: { active: ['suspended', 'revoked', 'completed'], suspended: ['active', 'revoked'], completed: [], revoked: [] },
  actions: [
    createAction({
      id: 'M42.A01', name: 'Enroll learner in course',
      description: 'Give a contact access to a published course. Fails if they already hold a non-revoked enrollment or have not completed the course prerequisites.',
      synonyms: ['sign up learner', 'add student to course', 'enrol contact', 'give course access'],
      needs: ['M01.A03', 'M40.A03'],
      entity: 'enrollments',
      input: z.object({
        courseId: z.string().describe('courses id'),
        contactId: z.string().describe('contacts id'),
        expiresAt: iso.optional().describe('optional access end; must be in the future'),
      }),
      refs: { courseId: 'courses', contactId: 'contacts' },
      validate: (i, ctx) => {
        const course = assertRef(ctx.store, 'courses', i.courseId);
        if (course.archived || course.status !== 'published') throw new ActionError('GUARD_FAILED', `Course ${course.id} is not published`);
        const dup = ctx.store.c('enrollments').find((e) => e.courseId === i.courseId && e.contactId === i.contactId && e.status !== 'revoked');
        if (dup.length > 0) throw new ActionError('CONFLICT', `Contact ${i.contactId} is already enrolled in ${i.courseId} (${dup[0]!.id})`);
        for (const pre of course.prerequisiteIds) {
          const done = ctx.store.c('enrollments').count((e) => e.courseId === pre && e.contactId === i.contactId && e.status === 'completed');
          if (done === 0) throw new ActionError('GUARD_FAILED', `Prerequisite course ${pre} is not completed by ${i.contactId}`);
        }
        if (i.expiresAt && Date.parse(i.expiresAt) <= ctx.clock.now().getTime()) throw new ActionError('VALIDATION', 'expiresAt must be in the future');
      },
      build: (i, ctx) => ({
        courseId: i.courseId, contactId: i.contactId, status: 'active' as const,
        enrolledAt: ctx.clock.now().toISOString(), expiresAt: i.expiresAt ?? null, completedLessonIds: [], certificateIssuedAt: null,
      }),
    }),

    getAction({
      id: 'M42.A02', name: 'Get enrollment details',
      description: 'Fetch one enrollment by id with its status, expiry, completed lessons and certificate date.',
      synonyms: ['show enrollment', 'enrollment info', 'open enrolment'],
      overlapGroup: 'get',
      useWhen: 'You have an enrollment id. For percent complete use Get learner progress.',
      entity: 'enrollments',
    }),

    searchAction({
      id: 'M42.A03', name: 'Search enrollments',
      description: 'Find enrollments by course, learner, status, expiry window, or "expired" (expiry date has passed) and "hasCertificate".',
      synonyms: ['list enrollments', 'who is enrolled', 'expiring enrollments', "learner's courses"],
      overlapGroup: 'search',
      useWhen: 'Looking for who is enrolled in what. For lesson content use Search lessons.',
      needs: ['M40.A03', 'M01.A03'],
      entity: 'enrollments',
      textFields: ['id'],
      filters: {
        courseId: eq('courseId', z.string()),
        contactId: eq('contactId', z.string()),
        courseIds: inList('courseId', z.array(z.string())),
        contactIds: inList('contactId', z.array(z.string())),
        status: eq('status', status),
        statuses: inList('status', z.array(status)),
        expiresFrom: gte('expiresAt', iso),
        expiresTo: lte('expiresAt', iso),
        expired: derived(z.boolean().describe('expiry date passed'), (rec, v, ctx) => isExpired((rec as { expiresAt: string | null }).expiresAt, ctx.clock.now()) === v),
        hasCertificate: derived(z.boolean(), (rec, v) => ((rec as { certificateIssuedAt: string | null }).certificateIssuedAt !== null) === v),
      },
      defaultSort: (a, b) => b.enrolledAt.localeCompare(a.enrolledAt) || a.id.localeCompare(b.id),
    }),

    patchAction({
      id: 'M42.A04', name: 'Set enrollment expiry',
      description: 'Set or clear (null) when a learner\'s access ends. A new expiry must be in the future. Not allowed on revoked enrollments.',
      synonyms: ['extend access', 'change course access end date', 'limit enrollment', 'remove expiry'],
      entity: 'enrollments',
      input: z.object({ id: z.string(), expiresAt: iso.nullable() }),
      guard: (e, i, ctx) => {
        if (e.status === 'revoked') throw new ActionError('GUARD_FAILED', `Enrollment ${e.id} is revoked`);
        if (i.expiresAt !== null && !(Date.parse(i.expiresAt) > ctx.clock.now().getTime())) throw new ActionError('VALIDATION', 'expiresAt must be in the future');
      },
      apply: (_e, i) => ({ expiresAt: i.expiresAt }),
    }),

    transitionAction({
      id: 'M42.A05', name: 'Suspend enrollment',
      description: 'Temporarily block a learner from the course while keeping their progress. Reversible with Resume enrollment.',
      synonyms: ['pause enrollment', 'freeze course access', 'put learner on hold'],
      entity: 'enrollments', to: 'suspended', from: ['active'],
    }),

    transitionAction({
      id: 'M42.A06', name: 'Resume enrollment',
      description: 'Re-activate a suspended enrollment. Fails if its expiry date has already passed (set a new expiry first).',
      synonyms: ['unsuspend enrollment', 'restore course access', 'reactivate learner'],
      entity: 'enrollments', to: 'active', from: ['suspended'],
      guard: (e, _i, ctx) => {
        if (isExpired(e.expiresAt, ctx.clock.now())) throw new ActionError('GUARD_FAILED', `Enrollment ${e.id} expired at ${e.expiresAt}; set a new expiry first`);
      },
    }),

    transitionAction({
      id: 'M42.A07', name: 'Revoke enrollment',
      description: 'Permanently end a learner\'s access to a course. The record and progress are kept but the enrollment cannot be resumed.',
      synonyms: ['remove learner from course', 'cancel enrollment', 'take away course access', 'unenroll'],
      overlapGroup: 'cancel',
      useWhen: 'Ending a learner\'s course access. To pause temporarily use Suspend enrollment.',
      entity: 'enrollments', to: 'revoked', from: ['active', 'suspended'], risk: 'destructive',
    }),

    customAction({
      id: 'M42.A08', name: 'Record lesson completion',
      description: 'Mark a lesson as completed for a learner. Requires an active, unexpired enrollment and a published lesson of that course whose release date has passed. Completing the last published lesson marks the enrollment completed. Idempotent.',
      synonyms: ['mark lesson done', 'learner finished lesson', 'log lesson progress', 'tick off lesson'],
      needs: ['M42.A03', 'M41.A03'],
      kind: 'patch', entity: 'enrollments', risk: 'write', idempotent: true,
      input: z.object({ enrollmentId: z.string(), lessonId: z.string() }),
      output: z.object({ enrollment: ENTITIES.enrollments.schema, progress: progressShape, alreadyCompleted: z.boolean() }),
      handler: (i, ctx) => {
        const enr = assertRef(ctx.store, 'enrollments', i.enrollmentId);
        const lesson = assertRef(ctx.store, 'lessons', i.lessonId);
        if (enr.status !== 'active') throw new ActionError('GUARD_FAILED', `Enrollment ${enr.id} is ${enr.status}; only active enrollments can record progress`);
        if (isExpired(enr.expiresAt, ctx.clock.now())) throw new ActionError('GUARD_FAILED', `Enrollment ${enr.id} expired at ${enr.expiresAt}`);
        if (lesson.courseId !== enr.courseId) throw new ActionError('VALIDATION', `Lesson ${lesson.id} is not part of course ${enr.courseId}`);
        if (lesson.status !== 'published') throw new ActionError('GUARD_FAILED', `Lesson ${lesson.id} is ${lesson.status}`);
        if (!isReleased(lesson.releaseAt, ctx.clock.now())) throw new ActionError('GUARD_FAILED', `Lesson ${lesson.id} is not released until ${lesson.releaseAt}`);
        if (enr.completedLessonIds.includes(lesson.id)) {
          return { enrollment: enr, progress: enrollmentProgress(ctx.store, enr.id), alreadyCompleted: true };
        }
        let updated = ctx.store.c('enrollments').update(enr.id, { completedLessonIds: [...enr.completedLessonIds, lesson.id] }).after!;
        const progress = enrollmentProgress(ctx.store, enr.id);
        if (progress.total > 0 && progress.completed === progress.total) {
          updated = ctx.store.c('enrollments').update(enr.id, { status: 'completed' }).after!;
        }
        return { enrollment: updated, progress, alreadyCompleted: false };
      },
    }),

    customAction({
      id: 'M42.A09', name: 'Get learner progress',
      description: 'Report how far a learner is in a course: completed lessons / total published lessons, percent, the lessons still to do, and the certificate date.',
      synonyms: ['how far is learner', 'course completion percent', 'student progress', 'what lessons are left'],
      needs: ['M42.A03'],
      entity: 'enrollments', risk: 'read',
      input: z.object({ enrollmentId: z.string() }),
      output: z.object({
        enrollmentId: z.string(), contactId: z.string(), courseId: z.string(), status: status,
        completed: z.number(), total: z.number(), percent: z.number(),
        remainingLessonIds: z.array(z.string()), nextLessonId: z.string().nullable(), certificateIssuedAt: z.string().nullable(),
      }),
      handler: (i, ctx) => {
        const enr = assertRef(ctx.store, 'enrollments', i.enrollmentId);
        const p = enrollmentProgress(ctx.store, enr.id);
        return {
          enrollmentId: enr.id, contactId: enr.contactId, courseId: enr.courseId, status: enr.status,
          completed: p.completed, total: p.total, percent: p.percent, remainingLessonIds: p.remainingLessonIds,
          nextLessonId: p.remainingLessonIds[0] ?? null, certificateIssuedAt: enr.certificateIssuedAt,
        };
      },
    }),

    patchAction({
      id: 'M42.A10', name: 'Issue course completion certificate',
      description: 'Issue the completion certificate for a learner who has completed 100% of the published lessons. Only once per enrollment; marks the enrollment completed.',
      synonyms: ['give certificate', 'award course certificate', 'generate completion certificate', 'certify learner'],
      entity: 'enrollments',
      input: z.object({ id: z.string().describe('enrollments id') }),
      guard: (e, _i, ctx) => {
        if (e.certificateIssuedAt) throw new ActionError('CONFLICT', `Certificate already issued for ${e.id} at ${e.certificateIssuedAt}`);
        if (e.status === 'revoked' || e.status === 'suspended') throw new ActionError('GUARD_FAILED', `Enrollment ${e.id} is ${e.status}`);
        const p = enrollmentProgress(ctx.store, e.id);
        if (p.total === 0 || p.completed < p.total) {
          throw new ActionError('GUARD_FAILED', `Course is ${p.percent}% complete (${p.completed}/${p.total}); 100% is required for a certificate`);
        }
      },
      apply: (_e, _i, ctx) => ({ certificateIssuedAt: ctx.clock.now().toISOString(), status: 'completed' as const }),
    }),
  ],
});
