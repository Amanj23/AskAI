import { z } from 'zod';
import { address, baseShape, filterCond, iso, isoDate, isoOrNull, rid, ridOrNull } from './common.ts';

export const reviewRequestSchema = z.object({
  ...baseShape,
  contactId: rid,
  channel: z.enum(['sms', 'email']),
  status: z.enum(['draft', 'sent', 'cancelled', 'completed']),
  sentAt: isoOrNull,
});

export const reviewSchema = z.object({
  ...baseShape,
  contactId: ridOrNull,
  requestId: ridOrNull,
  rating: z.number().int().min(1).max(5),
  comment: z.string(),
  source: z.enum(['google', 'facebook', 'yelp', 'direct']),
  responseText: z.string().nullable(),
  responseStatus: z.enum(['none', 'draft', 'published']),
  respondedAt: isoOrNull,
});

export const businessListingSchema = z.object({
  ...baseShape,
  name: z.string().min(1),
  address,
  phone: z.string(),
  hours: z.record(z.string(), z.string()),
  categories: z.array(z.string()),
  directory: z.string(),
  status: z.enum(['draft', 'published']),
  syncStatus: z.enum(['pending', 'synced', 'error']),
  lastSyncedAt: isoOrNull,
});

export const ticketSchema = z.object({
  ...baseShape,
  subject: z.string().min(1),
  description: z.string(),
  contactId: ridOrNull,
  ownerId: ridOrNull,
  priority: z.enum(['low', 'medium', 'high', 'urgent']),
  status: z.enum(['open', 'pending', 'resolved', 'closed']),
  notes: z.array(z.object({ id: rid, authorId: rid, body: z.string(), at: iso })),
  replies: z.array(z.object({ id: rid, authorId: rid, body: z.string(), at: iso })),
  slaDueAt: iso,
  firstResponseAt: isoOrNull,
});

export const userSchema = z.object({
  ...baseShape,
  name: z.string().min(1),
  email: z.string(),
  role: z.enum(['admin', 'manager', 'sales_rep', 'support_agent', 'marketer', 'instructor']),
  status: z.enum(['active', 'invited', 'deactivated']),
  lastLoginAt: isoOrNull,
});

export const teamSchema = z.object({
  ...baseShape,
  name: z.string().min(1),
  memberIds: z.array(rid),
  managerId: ridOrNull,
  assignmentStrategy: z.enum(['round_robin', 'least_busy', 'manual']),
  archived: z.boolean(),
});

export const savedReportSchema = z.object({
  ...baseShape,
  name: z.string().min(1),
  entity: z.string(),
  metric: z.enum(['count', 'sum']),
  metricField: z.string().nullable(),
  filters: z.array(filterCond),
  dateField: z.string().nullable(),
  dateRange: z.object({ from: isoDate, to: isoDate }).nullable(),
  groupBy: z.string().nullable(),
  schedule: z.object({ frequency: z.enum(['daily', 'weekly', 'monthly']), recipients: z.array(z.string()) }).nullable(),
  lastRunAt: isoOrNull,
});
