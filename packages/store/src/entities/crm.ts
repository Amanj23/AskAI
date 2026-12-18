import { z } from 'zod';
import {
  address, baseShape, entityRefOrNull, filterCond, iso, isoOrNull, money, currency, rid, ridOrNull,
} from './common.ts';

export const contactSchema = z.object({
  ...baseShape,
  firstName: z.string().min(1),
  lastName: z.string(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  companyId: ridOrNull,
  ownerId: ridOrNull,
  source: z.string(),
  timezone: z.string(),
  city: z.string(),
  communicationPreferences: z.object({
    sms: z.boolean(),
    email: z.boolean(),
    phone: z.boolean(),
    preferredChannel: z.enum(['sms', 'email', 'phone']).nullable(),
    smsOptOutAt: isoOrNull,
    emailUnsubscribedAt: isoOrNull,
  }),
  relationships: z.array(z.object({ contactId: rid, type: z.string() })),
  mergedIntoId: ridOrNull,
  archived: z.boolean(),
});

export const companySchema = z.object({
  ...baseShape,
  name: z.string().min(1),
  domain: z.string().nullable(),
  industry: z.string(),
  phone: z.string().nullable(),
  employeeCount: z.number().int().nonnegative(),
  address,
  accountManagerId: ridOrNull,
  mergedIntoId: ridOrNull,
  archived: z.boolean(),
});

export const leadSchema = z.object({
  ...baseShape,
  contactId: rid,
  source: z.enum([
    'facebook_ads', 'google_ads', 'website_form', 'referral', 'organic', 'event', 'cold_outreach', 'partner',
  ]),
  campaignId: ridOrNull,
  status: z.enum(['new', 'contacted', 'qualified', 'disqualified', 'converted']),
  score: z.number().int().min(0).max(100),
  ownerId: ridOrNull,
  qualificationAnswers: z.record(z.string(), z.string()),
  disqualifiedReason: z.string().nullable(),
  convertedOpportunityId: ridOrNull,
});

export const opportunitySchema = z.object({
  ...baseShape,
  name: z.string().min(1),
  contactId: rid,
  companyId: ridOrNull,
  leadId: ridOrNull,
  pipelineId: rid,
  stageId: rid,
  status: z.enum(['open', 'won', 'lost']),
  valueMinor: money,
  currency,
  ownerId: ridOrNull,
  expectedCloseDate: isoOrNull,
  lostReason: z.string().nullable(),
  closedAt: isoOrNull,
});

export const pipelineStage = z.object({
  id: rid,
  name: z.string().min(1),
  order: z.number().int().nonnegative(),
  winProbability: z.number().min(0).max(100),
});

export const pipelineSchema = z.object({
  ...baseShape,
  name: z.string().min(1),
  stages: z.array(pipelineStage),
  archived: z.boolean(),
});

export const taskSchema = z.object({
  ...baseShape,
  title: z.string().min(1),
  description: z.string(),
  contactId: ridOrNull,
  relatedEntity: entityRefOrNull,
  ownerId: ridOrNull,
  dueAt: isoOrNull,
  priority: z.enum(['low', 'medium', 'high', 'urgent']),
  status: z.enum(['open', 'completed', 'cancelled']),
  completedAt: isoOrNull,
});

export const noteSchema = z.object({
  ...baseShape,
  body: z.string(),
  authorId: ridOrNull,
  attachedTo: entityRefOrNull,
  pinned: z.boolean(),
  revisions: z.array(z.object({ at: iso, body: z.string(), authorId: ridOrNull })),
});

export const tagSchema = z.object({
  ...baseShape,
  name: z.string().min(1),
  color: z.string(),
});

export const tagAssignmentSchema = z.object({
  ...baseShape,
  tagId: rid,
  entity: z.string(),
  recordId: rid,
});

export const smartListSchema = z.object({
  ...baseShape,
  name: z.string().min(1),
  entity: z.string(),
  filters: z.array(filterCond),
});

export const customFieldSchema = z.object({
  ...baseShape,
  entity: z.string(),
  key: z.string(),
  label: z.string(),
  type: z.enum(['text', 'number', 'dropdown', 'date', 'checkbox']),
  helpText: z.string(),
  required: z.boolean(),
  validation: z
    .object({ min: z.number().nullable(), max: z.number().nullable(), pattern: z.string().nullable() })
    .nullable(),
  options: z.array(z.object({ value: z.string(), label: z.string(), retired: z.boolean() })),
  archived: z.boolean(),
});

export const customFieldValueSchema = z.object({
  ...baseShape,
  fieldId: rid,
  entity: z.string(),
  recordId: rid,
  value: z.union([z.string(), z.number(), z.boolean(), z.null()]),
});
