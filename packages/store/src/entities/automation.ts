import { z } from 'zod';
import { baseShape, filterCond, iso, isoOrNull, rid, ridOrNull } from './common.ts';

export const campaignSchema = z.object({
  ...baseShape,
  name: z.string().min(1),
  status: z.enum(['draft', 'scheduled', 'running', 'paused', 'completed']),
  smartListId: ridOrNull,
  audienceContactIds: z.array(rid),
  steps: z.array(
    z.object({
      id: rid,
      channel: z.enum(['sms', 'email']),
      templateId: ridOrNull,
      delayHours: z.number().int().nonnegative(),
    }),
  ),
  scheduleAt: isoOrNull,
  launchedAt: isoOrNull,
  stats: z.object({ sent: z.number().int(), delivered: z.number().int(), opened: z.number().int(), replied: z.number().int() }),
});

export const workflowSchema = z.object({
  ...baseShape,
  name: z.string().min(1),
  status: z.enum(['draft', 'published', 'paused']),
  triggerId: ridOrNull,
  steps: z.array(
    z.object({
      id: rid,
      order: z.number().int().nonnegative(),
      type: z.enum(['send_email', 'send_sms', 'wait', 'create_task', 'add_tag', 'assign_owner', 'if_else', 'webhook']),
      config: z.record(z.string(), z.unknown()),
    }),
  ),
});

export const workflowRunSchema = z.object({
  ...baseShape,
  workflowId: rid,
  contactId: ridOrNull,
  status: z.enum(['running', 'completed', 'failed']),
  startedAt: iso,
  completedAt: isoOrNull,
  stepsCompleted: z.number().int().nonnegative(),
  error: z.string().nullable(),
});

export const eventTriggerSchema = z.object({
  ...baseShape,
  name: z.string().min(1),
  eventType: z.string(),
  conditions: z.array(filterCond),
  workflowId: ridOrNull,
  enabled: z.boolean(),
});

export const triggerFiringSchema = z.object({
  ...baseShape,
  triggerId: rid,
  firedAt: iso,
  payload: z.record(z.string(), z.unknown()),
  matched: z.boolean(),
  runId: ridOrNull,
  test: z.boolean(),
});

const formField = z.object({
  id: rid,
  label: z.string(),
  type: z.enum(['text', 'email', 'phone', 'textarea', 'dropdown', 'checkbox', 'date']),
  required: z.boolean(),
  order: z.number().int().nonnegative(),
  options: z.array(z.string()),
  validation: z.object({ minLength: z.number().nullable(), maxLength: z.number().nullable(), pattern: z.string().nullable() }),
});

export const formSchema = z.object({
  ...baseShape,
  name: z.string().min(1),
  status: z.enum(['draft', 'published']),
  fields: z.array(formField),
});

export const formSubmissionSchema = z.object({
  ...baseShape,
  formId: rid,
  contactId: ridOrNull,
  data: z.record(z.string(), z.string()),
  submittedAt: iso,
});

const surveyQuestion = z.object({
  id: rid,
  order: z.number().int().nonnegative(),
  text: z.string(),
  type: z.enum(['rating', 'text', 'single_choice', 'multi_choice', 'nps']),
  options: z.array(z.string()),
  branching: z.array(z.object({ ifAnswer: z.string(), goToQuestionId: rid })),
});

export const surveySchema = z.object({
  ...baseShape,
  name: z.string().min(1),
  status: z.enum(['draft', 'published', 'closed']),
  questions: z.array(surveyQuestion),
});

export const surveyResponseSchema = z.object({
  ...baseShape,
  surveyId: rid,
  contactId: ridOrNull,
  answers: z.array(z.object({ questionId: rid, answer: z.string() })),
  submittedAt: iso,
});
