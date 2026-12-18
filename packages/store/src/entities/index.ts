import type { z } from 'zod';
import type { ModuleId } from '@askai/core';
import { campaignSchema, eventTriggerSchema, formSchema, formSubmissionSchema, surveyResponseSchema, surveySchema, triggerFiringSchema, workflowRunSchema, workflowSchema } from './automation.ts';
import { businessListingSchema, reviewRequestSchema, reviewSchema, savedReportSchema, teamSchema, ticketSchema, userSchema } from './admin.ts';
import { couponSchema, invoiceSchema, orderSchema, paymentRequestSchema, paymentSchema, priceSchema, productSchema, quoteSchema, refundSchema, subscriptionSchema, taxExemptionSchema, taxRuleSchema } from './commerce.ts';
import { blogPostSchema, funnelSchema, landingPageSchema, mediaAssetSchema, websiteSchema } from './content.ts';
import { companySchema, contactSchema, customFieldSchema, customFieldValueSchema, leadSchema, noteSchema, opportunitySchema, pipelineSchema, smartListSchema, tagAssignmentSchema, tagSchema, taskSchema } from './crm.ts';
import { communityChannelSchema, communityPostSchema, communitySchema, courseSchema, enrollmentSchema, lessonSchema, membershipPlanSchema, membershipSchema } from './learning.ts';
import { conversationSchema, emailMessageSchema, messageTemplateSchema, outboxItemSchema, smsMessageSchema } from './messaging.ts';
import { appointmentSchema, availabilitySchema, bookingPageSchema, calendarSchema, eventRegistrationSchema, eventSchema } from './scheduling.ts';

export interface EntityDef<S extends z.ZodType<{ id: string }> = z.ZodType<{ id: string }>> {
  schema: S;
  /** Id prefix, e.g. "con" gives "con_0001". */
  prefix: string;
  /** The catalog module that owns the entity (sub-entities use their parent module). */
  module: ModuleId;
}

function def<S extends z.ZodType<{ id: string }>>(schema: S, prefix: string, module: ModuleId): EntityDef<S> {
  return { schema, prefix, module };
}

const defs = {
  contacts: def(contactSchema, 'con', 'M01'),
  companies: def(companySchema, 'cmp', 'M02'),
  leads: def(leadSchema, 'led', 'M03'),
  opportunities: def(opportunitySchema, 'opp', 'M04'),
  pipelines: def(pipelineSchema, 'pip', 'M05'),
  tasks: def(taskSchema, 'tsk', 'M06'),
  notes: def(noteSchema, 'not', 'M07'),
  tags: def(tagSchema, 'tag', 'M08'),
  tagAssignments: def(tagAssignmentSchema, 'tga', 'M08'),
  smartLists: def(smartListSchema, 'sml', 'M09'),
  customFields: def(customFieldSchema, 'cfd', 'M10'),
  customFieldValues: def(customFieldValueSchema, 'cfv', 'M10'),
  conversations: def(conversationSchema, 'cnv', 'M11'),
  smsMessages: def(smsMessageSchema, 'sms', 'M12'),
  emailMessages: def(emailMessageSchema, 'eml', 'M13'),
  outbox: def(outboxItemSchema, 'obx', 'M13'),
  messageTemplates: def(messageTemplateSchema, 'tpl', 'M14'),
  campaigns: def(campaignSchema, 'cmg', 'M15'),
  workflows: def(workflowSchema, 'wfl', 'M16'),
  workflowRuns: def(workflowRunSchema, 'wfr', 'M16'),
  eventTriggers: def(eventTriggerSchema, 'trg', 'M17'),
  triggerFirings: def(triggerFiringSchema, 'tfr', 'M17'),
  forms: def(formSchema, 'frm', 'M18'),
  formSubmissions: def(formSubmissionSchema, 'fsb', 'M18'),
  surveys: def(surveySchema, 'srv', 'M19'),
  surveyResponses: def(surveyResponseSchema, 'srr', 'M19'),
  calendars: def(calendarSchema, 'cal', 'M20'),
  appointments: def(appointmentSchema, 'apt', 'M21'),
  availability: def(availabilitySchema, 'avl', 'M22'),
  bookingPages: def(bookingPageSchema, 'bkp', 'M23'),
  events: def(eventSchema, 'evt', 'M24'),
  eventRegistrations: def(eventRegistrationSchema, 'reg', 'M24'),
  products: def(productSchema, 'prd', 'M25'),
  prices: def(priceSchema, 'prc', 'M26'),
  quotes: def(quoteSchema, 'quo', 'M27'),
  invoices: def(invoiceSchema, 'inv', 'M28'),
  payments: def(paymentSchema, 'pay', 'M29'),
  paymentRequests: def(paymentRequestSchema, 'prq', 'M29'),
  subscriptions: def(subscriptionSchema, 'sub', 'M30'),
  coupons: def(couponSchema, 'cpn', 'M31'),
  orders: def(orderSchema, 'ord', 'M32'),
  refunds: def(refundSchema, 'rfd', 'M33'),
  taxRules: def(taxRuleSchema, 'txr', 'M34'),
  taxExemptions: def(taxExemptionSchema, 'txe', 'M34'),
  websites: def(websiteSchema, 'web', 'M35'),
  funnels: def(funnelSchema, 'fnl', 'M36'),
  landingPages: def(landingPageSchema, 'lpg', 'M37'),
  blogPosts: def(blogPostSchema, 'blg', 'M38'),
  mediaAssets: def(mediaAssetSchema, 'med', 'M39'),
  courses: def(courseSchema, 'crs', 'M40'),
  lessons: def(lessonSchema, 'les', 'M41'),
  enrollments: def(enrollmentSchema, 'enr', 'M42'),
  communities: def(communitySchema, 'com', 'M43'),
  communityChannels: def(communityChannelSchema, 'chn', 'M43'),
  communityPosts: def(communityPostSchema, 'cpo', 'M43'),
  membershipPlans: def(membershipPlanSchema, 'mpl', 'M44'),
  memberships: def(membershipSchema, 'mem', 'M44'),
  reviewRequests: def(reviewRequestSchema, 'rrq', 'M45'),
  reviews: def(reviewSchema, 'rev', 'M45'),
  businessListings: def(businessListingSchema, 'lst', 'M46'),
  tickets: def(ticketSchema, 'tkt', 'M47'),
  users: def(userSchema, 'usr', 'M48'),
  teams: def(teamSchema, 'tem', 'M49'),
  savedReports: def(savedReportSchema, 'rpt', 'M50'),
} as const;

export type EntityKey = keyof typeof defs;
export type EntityTypes = { [K in EntityKey]: z.infer<(typeof defs)[K]['schema']> };
export const ENTITIES: Record<EntityKey, EntityDef> & typeof defs = defs;
export const ENTITY_KEYS = Object.keys(defs) as EntityKey[];

export type OutboxItem = EntityTypes['outbox'];
export type Contact = EntityTypes['contacts'];
export type Invoice = EntityTypes['invoices'];
export type Lead = EntityTypes['leads'];
