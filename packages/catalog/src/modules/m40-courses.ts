/**
 * M40 Courses. Catalog: "Configure learning programs and their structure."
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import type { HandlerContext } from '@askai/core';
import type { Store } from '@askai/store';
import { defineModule, getAction, searchAction, createAction, patchAction, transitionAction, archiveAction, eq } from '../factories/index.ts';
import { nextSubId, assertPermutation } from './_shared-d.ts';

const status = z.enum(['draft', 'published']);

/** True when `target` is reachable from `from` by following prerequisiteIds. */
function reaches(ctx: HandlerContext<Store>, from: string, target: string, seen = new Set<string>()): boolean {
  if (from === target) return true;
  if (seen.has(from)) return false;
  seen.add(from);
  return (ctx.store.c('courses').get(from)?.prerequisiteIds ?? []).some((p) => reaches(ctx, p, target, seen));
}

export default defineModule({
  id: 'M40',
  key: 'courses',
  name: 'Courses',
  description: 'Configure learning programs and their structure.',
  entity: 'courses',
  stateMachine: { draft: ['published'], published: [] },
  actions: [
    createAction({
      id: 'M40.A01', name: 'Create course',
      description: 'Create a draft course with title, description and optional instructor. Add sections and lessons before publishing.',
      synonyms: ['new course', 'build a training program', 'set up a class', 'start an academy course'],
      overlapGroup: 'create', useWhen: 'Creating a learning program. For a lesson inside a course use Create lesson.',
      needs: ['M48.A03'], entity: 'courses',
      input: z.object({ title: z.string().min(1).max(200), description: z.string().max(5000).default(''), instructorId: z.string().optional() }),
      refs: { instructorId: 'users' },
      validate: (i, ctx) => {
        if (ctx.store.c('courses').count((c) => !c.archived && c.title.toLowerCase() === i.title.toLowerCase()) > 0) throw new ActionError('CONFLICT', `A course titled "${i.title}" already exists`);
        if (i.instructorId && ctx.store.c('users').require(i.instructorId).status === 'deactivated') throw new ActionError('GUARD_FAILED', 'Instructor is deactivated');
      },
      build: (i) => ({ title: i.title, description: i.description, instructorId: i.instructorId ?? null, sections: [], prerequisiteIds: [], status: 'draft' as const, archived: false }),
    }),

    getAction({
      id: 'M40.A02', name: 'Get course details',
      description: 'Fetch one course with sections, instructor, prerequisites and status.',
      synonyms: ['show course', 'course info', 'open course'],
      overlapGroup: 'get', useWhen: 'The record is a course.', needs: ['M40.A03'], entity: 'courses',
    }),

    searchAction({
      id: 'M40.A03', name: 'Search courses',
      description: 'Find courses by title/description, status, instructor or archived state.',
      synonyms: ['list courses', 'find training', 'published courses', 'courses by instructor'],
      overlapGroup: 'search', useWhen: 'Looking for courses.', entity: 'courses', textFields: ['title', 'description'],
      filters: { status: eq('status', status), instructorId: eq('instructorId', z.string()) },
      defaultSort: (a, b) => a.title.localeCompare(b.title),
    }),

    patchAction({
      id: 'M40.A04', name: 'Update course details',
      description: 'Edit the title and/or description of a (non-archived) course.',
      synonyms: ['edit course', 'rename course', 'change course description'],
      entity: 'courses',
      input: z.object({ id: z.string(), title: z.string().min(1).max(200).optional(), description: z.string().max(5000).optional() }),
      guard: (c, i, ctx) => {
        if (i.title === undefined && i.description === undefined) throw new ActionError('VALIDATION', 'Provide title and/or description');
        if (i.title && ctx.store.c('courses').count((x) => x.id !== c.id && !x.archived && x.title.toLowerCase() === i.title!.toLowerCase()) > 0) throw new ActionError('CONFLICT', `A course titled "${i.title}" already exists`);
      },
      apply: (_c, i) => ({ ...(i.title !== undefined ? { title: i.title } : {}), ...(i.description !== undefined ? { description: i.description } : {}) }),
    }),

    patchAction({
      id: 'M40.A05', name: 'Add course section',
      description: 'Append a titled section to a course.',
      synonyms: ['new module in course', 'add a chapter', 'add unit'],
      entity: 'courses',
      input: z.object({ id: z.string(), title: z.string().min(1).max(200) }),
      guard: (c, i) => { if (c.sections.some((s) => s.title.toLowerCase() === i.title.toLowerCase())) throw new ActionError('CONFLICT', `Section "${i.title}" already exists in course ${c.id}`); },
      apply: (c, i) => ({ sections: [...c.sections, { id: nextSubId(`sec_${c.id}`, c.sections.map((s) => s.id)), title: i.title, order: c.sections.length }] }),
    }),

    patchAction({
      id: 'M40.A06', name: 'Reorder course sections',
      description: 'Set the order of a course\'s sections. sectionIds must be a permutation of the existing section ids.',
      synonyms: ['rearrange chapters', 'move section up', 'change section order'],
      overlapGroup: 'reorder', useWhen: 'Reordering sections of a course.', entity: 'courses',
      input: z.object({ id: z.string(), sectionIds: z.array(z.string()).min(1) }),
      guard: (c, i) => assertPermutation(c.sections.map((s) => s.id), i.sectionIds, 'section'),
      apply: (c, i) => ({ sections: i.sectionIds.map((sid, idx) => ({ ...c.sections.find((s) => s.id === sid)!, order: idx })) }),
    }),

    patchAction({
      id: 'M40.A07', name: 'Assign course instructor',
      description: 'Set the instructor (a non-deactivated user) of a course.',
      synonyms: ['who teaches this', 'set teacher', 'change instructor'],
      overlapGroup: 'assign_owner', useWhen: 'The record is a course (instructor, not owner).',
      kind: 'link', needs: ['M48.A03'], entity: 'courses',
      input: z.object({ id: z.string(), instructorId: z.string() }),
      refs: { instructorId: 'users' },
      guard: (_c, i, ctx) => { if (ctx.store.c('users').require(i.instructorId).status === 'deactivated') throw new ActionError('GUARD_FAILED', 'Instructor is deactivated'); },
      apply: (_c, i) => ({ instructorId: i.instructorId }),
    }),

    patchAction({
      id: 'M40.A08', name: 'Set course prerequisites',
      description: 'Replace the list of courses that must be completed first. Rejects self-reference, archived courses and any circular chain.',
      synonyms: ['require course before', 'prerequisite courses', 'course must follow'],
      kind: 'link', needs: ['M40.A03'], entity: 'courses',
      input: z.object({ id: z.string(), prerequisiteIds: z.array(z.string()).max(20) }),
      refs: { prerequisiteIds: 'courses' },
      guard: (c, i, ctx) => {
        for (const p of new Set(i.prerequisiteIds)) {
          if (p === c.id) throw new ActionError('VALIDATION', 'A course cannot be its own prerequisite');
          if (ctx.store.c('courses').require(p).archived) throw new ActionError('GUARD_FAILED', `Prerequisite ${p} is archived`);
          if (reaches(ctx, p, c.id)) throw new ActionError('GUARD_FAILED', `Prerequisite ${p} already depends on ${c.id}; this would create a cycle`);
        }
      },
      apply: (_c, i) => ({ prerequisiteIds: [...new Set(i.prerequisiteIds)] }),
    }),

    transitionAction({
      id: 'M40.A09', name: 'Publish course',
      description: 'Make a draft course available. Requires at least one section containing at least one lesson.',
      synonyms: ['launch course', 'go live with course', 'release training'],
      overlapGroup: 'publish', useWhen: 'The record is a course.',
      entity: 'courses', to: 'published', from: ['draft'], risk: 'external',
      guard: (c, _i, ctx) => {
        if (c.archived) throw new ActionError('GUARD_FAILED', `Course ${c.id} is archived`);
        if (c.sections.length === 0) throw new ActionError('GUARD_FAILED', `Course ${c.id} has no sections`);
        const hasLesson = c.sections.some((s) => ctx.store.c('lessons').count((l) => l.courseId === c.id && l.sectionId === s.id) > 0);
        if (!hasLesson) throw new ActionError('GUARD_FAILED', `Course ${c.id} needs at least one section with a lesson`);
      },
    }),

    archiveAction({
      id: 'M40.A10', name: 'Archive course',
      description: 'Archive a course so it is hidden from default searches and can no longer be edited. Existing records are kept.',
      synonyms: ['retire course', 'hide course', 'shelve training'],
      overlapGroup: 'archive', useWhen: 'The record is a course.', entity: 'courses',
    }),
  ],
});
