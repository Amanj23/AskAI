/**
 * M19 Surveys. Catalog: "Collect feedback with branching questionnaires."
 * Questions can only be edited while the survey is a draft. Branching is forward-only (goTo a later question),
 * so a response path can never loop. Multi-choice answers are option texts joined with "|".
 */
import { z } from 'zod';
import { ENTITIES } from '@askai/store';
import type { EntityTypes } from '@askai/store';
import { ActionError } from '@askai/core';
import {
  defineModule, getAction, searchAction, createAction, transitionAction, customAction, assertRef, eq, inList, contains,
} from '../factories/index.ts';
import { upd } from './_shared-b.ts';

type Survey = EntityTypes['surveys'];
type Question = Survey['questions'][number];

const status = z.enum(['draft', 'published', 'closed']);
const qType = z.enum(['rating', 'text', 'single_choice', 'multi_choice', 'nps']);

const questionInput = z.object({
  text: z.string().min(1).max(500),
  type: qType,
  options: z.array(z.string().min(1).max(200)).max(30).optional().describe('choices for single/multi choice; rating defaults to 1-5, nps to 0-10'),
});
type QuestionInput = z.infer<typeof questionInput>;

const range = (a: number, b: number): string[] => Array.from({ length: b - a + 1 }, (_, k) => String(a + k));

function normalizeOptions(type: Question['type'], options: string[] | undefined, text: string): string[] {
  if (type === 'rating') return range(1, 5);
  if (type === 'nps') return range(0, 10);
  if (type === 'text') {
    if (options && options.length) throw new ActionError('VALIDATION', `Text question "${text}" takes no options`);
    return [];
  }
  const opts = [...new Set(options ?? [])];
  if (opts.length < 2) throw new ActionError('VALIDATION', `Choice question "${text}" needs at least two options`);
  return opts;
}

const nextQid = (qs: Question[]): string => `q${qs.reduce((m, q) => Math.max(m, Number(/(\d+)$/.exec(q.id)?.[1] ?? 0)), 0) + 1}`;
const sorted = (qs: Question[]): Question[] => [...qs].sort((a, b) => a.order - b.order);
const renumber = (qs: Question[]): Question[] => qs.map((q, order) => ({ ...q, order }));

function toQuestion(qi: QuestionInput, id: string, order: number): Question {
  return { id, order, text: qi.text, type: qi.type, options: normalizeOptions(qi.type, qi.options, qi.text), branching: [] };
}

function assertDraft(s: Survey): void {
  if (s.status !== 'draft') throw new ActionError('GUARD_FAILED', `Survey ${s.id} is ${s.status}; questions can only be changed while it is a draft`);
}

const svOut = ENTITIES.surveys.schema;

/** Questions on the path a respondent could take: an unanswered question falls through to the next one. */
function walkPath(qs: Question[], answers: Map<string, string>): Set<string> {
  const ordered = sorted(qs);
  const path = new Set<string>();
  let cur: Question | undefined = ordered[0];
  while (cur && !path.has(cur.id)) {
    path.add(cur.id);
    const ans = answers.get(cur.id);
    const jump = ans === undefined ? undefined : cur.branching.find((b) => b.ifAnswer === ans);
    const idx = ordered.findIndex((q) => q.id === cur!.id);
    cur = jump ? ordered.find((q) => q.id === jump.goToQuestionId) : ordered[idx + 1];
  }
  return path;
}

export default defineModule({
  id: 'M19',
  key: 'surveys',
  name: 'Surveys',
  description: 'Collect feedback with branching questionnaires.',
  entity: 'surveys',
  stateMachine: { draft: ['published'], published: ['closed'] },
  actions: [
    createAction({
      id: 'M19.A01', name: 'Create survey',
      description: 'Create a draft survey with optional questions (rating 1-5, nps 0-10, text, single_choice, multi_choice). Publish it to collect responses.',
      synonyms: ['new survey', 'build a feedback questionnaire', 'set up an NPS survey', 'make a satisfaction survey'],
      overlapGroup: 'create',
      useWhen: 'Creating a questionnaire (supports branching). For simple lead capture use Create form.',
      entity: 'surveys',
      input: z.object({ name: z.string().min(1).max(160), questions: z.array(questionInput).max(50).default([]) }),
      validate: (i) => { i.questions.forEach((q, n) => toQuestion(q, `q${n + 1}`, n)); },
      build: (i) => ({ name: i.name, status: 'draft' as const, questions: i.questions.map((q, n) => toQuestion(q, `q${n + 1}`, n)) }),
    }),

    getAction({
      id: 'M19.A02', name: 'Get survey definition',
      description: 'Fetch one survey by id: status and its ordered questions with options and branching rules.',
      synonyms: ['show survey', 'survey questions', 'open survey'],
      overlapGroup: 'get',
      useWhen: 'You have a survey id. For answers use Get survey response summary.',
      entity: 'surveys',
    }),

    searchAction({
      id: 'M19.A03', name: 'List surveys',
      description: 'List surveys, filtered by name text or status.',
      synonyms: ['show surveys', 'find surveys', 'open surveys', 'which surveys are published'],
      overlapGroup: 'search',
      useWhen: 'Browsing or looking up surveys.',
      entity: 'surveys',
      textFields: ['name'],
      filters: {
        status: eq('status', status),
        statuses: inList('status', z.array(status)),
        name: contains('name', z.string()),
      },
      defaultSort: (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
    }),

    customAction({
      id: 'M19.A04', name: 'Add survey question',
      description: 'Add a question to a DRAFT survey at a 0-based position (default: the end). Rating gets options 1-5 and nps 0-10 automatically; choice questions need at least two options.',
      synonyms: ['add a question to the survey', 'new survey question', 'append question', 'insert a rating question'],
      needs: ['M19.A03'],
      entity: 'surveys',
      risk: 'write',
      input: z.object({ id: z.string(), question: questionInput, position: z.number().int().min(0).optional() }),
      output: svOut,
      handler: (i, ctx) => {
        const s = assertRef(ctx.store, 'surveys', i.id);
        assertDraft(s);
        const qs = sorted(s.questions);
        if (i.position !== undefined && i.position > qs.length) throw new ActionError('VALIDATION', `position ${i.position} is beyond the end (${qs.length} questions)`);
        qs.splice(i.position ?? qs.length, 0, toQuestion(i.question, nextQid(s.questions), 0));
        return upd(ctx, 'surveys', s.id, { questions: renumber(qs) });
      },
    }),

    customAction({
      id: 'M19.A05', name: 'Update survey question',
      description: 'Change the text, type or options of a question in a DRAFT survey. Changing type or options clears that question\'s branching rules (and any rule elsewhere that jumps to it keeps working).',
      synonyms: ['edit survey question', 'reword question', 'change question options', 'modify survey question'],
      needs: ['M19.A02'],
      entity: 'surveys',
      risk: 'write',
      input: z.object({
        id: z.string(), questionId: z.string(), text: z.string().min(1).max(500).optional(), type: qType.optional(),
        options: z.array(z.string().min(1).max(200)).max(30).optional(),
      }),
      output: svOut,
      handler: (i, ctx) => {
        const s = assertRef(ctx.store, 'surveys', i.id);
        assertDraft(s);
        const old = s.questions.find((q) => q.id === i.questionId);
        if (!old) throw new ActionError('NOT_FOUND', `Survey ${s.id} has no question ${i.questionId}`, { questionIds: s.questions.map((q) => q.id) });
        const text = i.text ?? old.text;
        const type = i.type ?? old.type;
        const shapeChanged = type !== old.type || i.options !== undefined;
        const options = shapeChanged ? normalizeOptions(type, i.options ?? (type === old.type ? old.options : undefined), text) : old.options;
        const next: Question = { ...old, text, type, options, branching: shapeChanged ? [] : old.branching };
        return upd(ctx, 'surveys', s.id, { questions: s.questions.map((q) => (q.id === old.id ? next : q)) });
      },
    }),

    customAction({
      id: 'M19.A06', name: 'Set question branching rules',
      description: 'Replace the branching rules of one question in a DRAFT survey: each rule says "if the answer is X, jump to question Y". Targets must be LATER questions (no loops) and X must be one of the question\'s options. Pass an empty list to clear.',
      synonyms: ['add skip logic', 'if answer then go to question', 'conditional questions', 'branch the survey'],
      needs: ['M19.A02'],
      entity: 'surveys',
      risk: 'write',
      input: z.object({
        id: z.string(), questionId: z.string(),
        rules: z.array(z.object({ ifAnswer: z.string().min(1), goToQuestionId: z.string() })).max(30),
      }),
      output: svOut,
      handler: (i, ctx) => {
        const s = assertRef(ctx.store, 'surveys', i.id);
        assertDraft(s);
        const q = s.questions.find((x) => x.id === i.questionId);
        if (!q) throw new ActionError('NOT_FOUND', `Survey ${s.id} has no question ${i.questionId}`, { questionIds: s.questions.map((x) => x.id) });
        if (i.rules.length && q.type === 'text') throw new ActionError('GUARD_FAILED', 'Free-text questions cannot branch; only rating, nps and choice questions can');
        const seen = new Set<string>();
        for (const r of i.rules) {
          if (seen.has(r.ifAnswer)) throw new ActionError('VALIDATION', `Two rules for answer "${r.ifAnswer}"`);
          seen.add(r.ifAnswer);
          if (!q.options.includes(r.ifAnswer)) throw new ActionError('VALIDATION', `"${r.ifAnswer}" is not an option of "${q.text}"`, { options: q.options });
          const target = s.questions.find((x) => x.id === r.goToQuestionId);
          if (!target) throw new ActionError('NOT_FOUND', `Survey ${s.id} has no question ${r.goToQuestionId}`);
          if (target.order <= q.order) throw new ActionError('VALIDATION', 'Branching can only jump forward to a later question');
        }
        return upd(ctx, 'surveys', s.id, { questions: s.questions.map((x) => (x.id === q.id ? { ...x, branching: i.rules } : x)) });
      },
    }),

    transitionAction({
      id: 'M19.A07', name: 'Publish survey',
      description: 'Publish a draft survey so it collects responses. Needs at least one question. Questions are locked afterwards.',
      synonyms: ['make the survey live', 'launch survey', 'activate survey', 'open survey for responses'],
      overlapGroup: 'publish',
      useWhen: 'Making a survey live. For forms use Publish form; for workflows Publish workflow.',
      needs: ['M19.A02'],
      entity: 'surveys', to: 'published', from: ['draft'], risk: 'external',
      guard: (s) => { if (s.questions.length === 0) throw new ActionError('GUARD_FAILED', `Survey ${s.id} has no questions; add at least one before publishing`); },
    }),

    transitionAction({
      id: 'M19.A08', name: 'Close survey',
      description: 'Close a published survey to stop collecting responses. Existing responses are kept; a closed survey cannot be reopened.',
      synonyms: ['end the survey', 'stop collecting responses', 'finish survey', 'shut survey'],
      overlapGroup: 'unpublish',
      useWhen: 'Ending response collection on a survey.',
      needs: ['M19.A03'],
      entity: 'surveys', to: 'closed', from: ['published'], risk: 'destructive',
    }),

    customAction({
      id: 'M19.A09', name: 'Submit simulated survey response',
      description: 'Simulate a respondent answering a published survey. answers lists {questionId, answer}; ratings/nps/choices must be valid options (multi_choice: options joined with "|"). Answers to questions skipped by branching are rejected; unanswered questions are allowed.',
      synonyms: ['answer the survey', 'test survey response', 'pretend someone filled the survey', 'simulate feedback'],
      needs: ['M19.A02'],
      entity: 'surveyResponses',
      risk: 'write',
      input: z.object({
        id: z.string().describe('surveys id'),
        answers: z.array(z.object({ questionId: z.string(), answer: z.string().min(1).max(2000) })).min(1).max(50),
        contactId: z.string().optional(),
      }),
      output: ENTITIES.surveyResponses.schema,
      handler: (i, ctx) => {
        const s = assertRef(ctx.store, 'surveys', i.id);
        if (s.status !== 'published') throw new ActionError('GUARD_FAILED', `Survey ${s.id} is ${s.status}; only published surveys accept responses`);
        if (i.contactId) assertRef(ctx.store, 'contacts', i.contactId);
        const byId = new Map(s.questions.map((q) => [q.id, q]));
        const answers = new Map<string, string>();
        const errors: string[] = [];
        for (const a of i.answers) {
          const q = byId.get(a.questionId);
          if (!q) { errors.push(`Unknown question ${a.questionId}`); continue; }
          if (answers.has(q.id)) { errors.push(`Question ${q.id} answered twice`); continue; }
          answers.set(q.id, a.answer);
          if (q.type === 'text') continue;
          const picked = q.type === 'multi_choice' ? a.answer.split('|') : [a.answer];
          const bad = picked.filter((p) => !q.options.includes(p));
          if (bad.length) errors.push(`"${bad.join('|')}" is not a valid answer for ${q.id} (options: ${q.options.join(', ')})`);
        }
        if (errors.length === 0) {
          const path = walkPath(s.questions, answers);
          for (const qid of answers.keys()) if (!path.has(qid)) errors.push(`Question ${qid} was skipped by branching and cannot be answered`);
        }
        if (errors.length) throw new ActionError('VALIDATION', `Response rejected: ${errors.join('; ')}`, { errors });
        const key = ctx.idempotencyKey;
        const prior = key === undefined ? undefined : ctx.store.idempotency.get(key);
        const existing = prior === undefined ? undefined : ctx.store.c('surveyResponses').get(prior);
        if (existing) return existing;
        const rec = ctx.store.c('surveyResponses').insert({
          surveyId: s.id, contactId: i.contactId ?? null, answers: i.answers, submittedAt: ctx.clock.now().toISOString(),
        });
        if (key !== undefined) ctx.store.idempotency.set(key, rec.id);
        return rec;
      },
    }),

    customAction({
      id: 'M19.A10', name: 'Get survey response summary',
      description: 'Summarize responses to a survey: response count, and per question the number answered plus an average (rating/nps), NPS score (nps: % promoters 9-10 minus % detractors 0-6), option counts (choices) or up to 3 sample answers (text).',
      synonyms: ['survey results', 'how did the survey go', 'average rating from survey', 'NPS result'],
      needs: ['M19.A03'],
      entity: 'surveyResponses',
      risk: 'read',
      input: z.object({ id: z.string() }),
      output: z.object({
        surveyId: z.string(), status, responseCount: z.number(),
        questions: z.array(z.object({
          questionId: z.string(), text: z.string(), type: qType, answered: z.number(), average: z.number().nullable(),
          npsScore: z.number().nullable(), counts: z.record(z.string(), z.number()), samples: z.array(z.string()),
        })),
      }),
      handler: (i, ctx) => {
        const s = assertRef(ctx.store, 'surveys', i.id);
        const responses = ctx.store.c('surveyResponses').find((r) => r.surveyId === s.id);
        const round = (n: number): number => Math.round(n * 100) / 100;
        const questions = sorted(s.questions).map((q) => {
          const given = responses.flatMap((r) => r.answers.filter((a) => a.questionId === q.id).map((a) => a.answer));
          const nums = given.map(Number).filter((n) => !Number.isNaN(n));
          const counts: Record<string, number> = {};
          if (q.type !== 'text') {
            for (const g of given) for (const part of q.type === 'multi_choice' ? g.split('|') : [g]) counts[part] = (counts[part] ?? 0) + 1;
          }
          const numeric = q.type === 'rating' || q.type === 'nps';
          const promoters = nums.filter((n) => n >= 9).length;
          const detractors = nums.filter((n) => n <= 6).length;
          return {
            questionId: q.id, text: q.text, type: q.type, answered: given.length,
            average: numeric && nums.length ? round(nums.reduce((a, b) => a + b, 0) / nums.length) : null,
            npsScore: q.type === 'nps' && nums.length ? round(((promoters - detractors) / nums.length) * 100) : null,
            counts, samples: q.type === 'text' ? given.slice(0, 3).map((g) => g.slice(0, 200)) : [],
          };
        });
        return { surveyId: s.id, status: s.status, responseCount: responses.length, questions };
      },
    }),
  ],
});
