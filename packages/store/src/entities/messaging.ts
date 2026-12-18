import { z } from 'zod';
import { baseShape, entityRefOrNull, iso, isoOrNull, rid, ridOrNull } from './common.ts';

export const conversationSchema = z.object({
  ...baseShape,
  contactId: rid,
  channel: z.enum(['sms', 'email', 'chat']),
  status: z.enum(['open', 'closed']),
  unread: z.boolean(),
  ownerId: ridOrNull,
  lastInboundAt: isoOrNull,
  lastOutboundAt: isoOrNull,
  comments: z.array(z.object({ id: z.string(), authorId: rid, body: z.string(), at: iso })),
});

export const smsMessageSchema = z.object({
  ...baseShape,
  conversationId: ridOrNull,
  contactId: rid,
  direction: z.enum(['inbound', 'outbound']),
  status: z.enum(['draft', 'scheduled', 'queued', 'sent', 'delivered', 'failed', 'cancelled', 'received']),
  body: z.string(),
  from: z.string(),
  to: z.string(),
  segments: z.number().int().positive(),
  sentAt: isoOrNull,
  scheduledAt: isoOrNull,
  deliveredAt: isoOrNull,
  failureReason: z.string().nullable(),
});

export const emailMessageSchema = z.object({
  ...baseShape,
  conversationId: ridOrNull,
  contactId: rid,
  direction: z.enum(['inbound', 'outbound']),
  status: z.enum(['draft', 'scheduled', 'sent', 'delivered', 'bounced', 'failed', 'cancelled']),
  purpose: z.enum(['invoice_reminder', 'follow_up', 'marketing', 'general']),
  relatedEntity: entityRefOrNull,
  subject: z.string(),
  body: z.string(),
  from: z.string(),
  to: z.string(),
  sentAt: isoOrNull,
  scheduledAt: isoOrNull,
  deliveredAt: isoOrNull,
  failureReason: z.string().nullable(),
});

export const messageTemplateSchema = z.object({
  ...baseShape,
  name: z.string().min(1),
  channel: z.enum(['sms', 'email']),
  subject: z.string().nullable(),
  body: z.string(),
  variables: z.array(z.string()),
  version: z.number().int().positive(),
  versions: z.array(
    z.object({ version: z.number().int().positive(), subject: z.string().nullable(), body: z.string(), at: iso }),
  ),
  archived: z.boolean(),
});

/** Simulated external effects: nothing leaves the process (A-11). */
export const outboxItemSchema = z.object({
  ...baseShape,
  channel: z.enum(['sms', 'email', 'publish', 'payment']),
  payload: z.record(z.string(), z.unknown()),
  status: z.enum(['queued', 'delivered', 'failed']),
});
