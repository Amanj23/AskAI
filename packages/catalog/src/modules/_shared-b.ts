/**
 * Shared helpers for modules M11-M20 (conversations, SMS, email, templates, campaigns, workflows, triggers, forms,
 * surveys, calendars). Pure functions plus small store helpers; nothing here names an action.
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import type { HandlerContext } from '@askai/core';
import type { EntityKey, EntityTypes, InsertInput, Store } from '@askai/store';
import { emitExternal } from '../factories/index.ts';

export type Ctx = HandlerContext<Store>;
export type Contact = EntityTypes['contacts'];
export type Sms = EntityTypes['smsMessages'];
export type Email = EntityTypes['emailMessages'];
export type Conversation = EntityTypes['conversations'];

export const iso = z.string().describe('ISO-8601 date-time');
export const entityRef = z.object({ entity: z.string(), id: z.string() });

/** The simulated business sender identities (same values the seed uses). */
export const BIZ_PHONE = '+1-555-0100';
export const BIZ_EMAIL = 'hello@acme-demo.test';

export const contactName = (c: Contact): string => `${c.firstName} ${c.lastName}`.trim();

export const HOUR_MS = 3_600_000;

/* ------------------------------------------------------------------ */
/* SMS segmentation (GSM-7 vs UCS-2)                                   */
/* ------------------------------------------------------------------ */

const GSM_BASIC = new Set(
  Array.from('@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà'),
);
/** GSM-7 extension table: each of these costs two septets (escape + char). */
const GSM_EXTENDED = new Set(Array.from('\f^{}\\[~]|€'));

export interface SmsSegmentation {
  encoding: 'GSM-7' | 'UCS-2';
  /** Characters as the user sees them (code points). */
  characters: number;
  /** Billable length: septets for GSM-7 (extension chars count 2), UTF-16 units for UCS-2. */
  encodedLength: number;
  segments: number;
  /** Capacity of a single, non-concatenated message (160 or 70). */
  singleLimit: number;
  /** Capacity of each part when concatenated (153 or 67; 7 / 3 units go to the UDH header). */
  perSegmentLimit: number;
  /** Units left in the last segment before another segment is needed. */
  remainingInSegment: number;
  /** Characters that force UCS-2 (empty when GSM-7). */
  nonGsmCharacters: string[];
}

/**
 * Segment an SMS body. GSM-7: 160 septets for one message, 153 per part when concatenated (extension characters
 * count 2). UCS-2 (any character outside GSM-7): 70 units for one message, 67 per part. Known simplification: an
 * extension character is not kept from straddling a segment boundary.
 */
export function segmentSms(body: string): SmsSegmentation {
  const chars = Array.from(body);
  const nonGsm = [...new Set(chars.filter((ch) => !GSM_BASIC.has(ch) && !GSM_EXTENDED.has(ch)))];
  if (nonGsm.length === 0) {
    const encodedLength = chars.reduce((n, ch) => n + (GSM_EXTENDED.has(ch) ? 2 : 1), 0);
    const segments = encodedLength === 0 ? 0 : encodedLength <= 160 ? 1 : Math.ceil(encodedLength / 153);
    const cap = segments <= 1 ? 160 : 153;
    return {
      encoding: 'GSM-7', characters: chars.length, encodedLength, segments, singleLimit: 160, perSegmentLimit: 153,
      remainingInSegment: segments === 0 ? 160 : segments * cap - encodedLength, nonGsmCharacters: [],
    };
  }
  const encodedLength = body.length; // UTF-16 code units: an emoji costs 2
  const segments = encodedLength <= 70 ? 1 : Math.ceil(encodedLength / 67);
  const cap = segments <= 1 ? 70 : 67;
  return {
    encoding: 'UCS-2', characters: chars.length, encodedLength, segments, singleLimit: 70, perSegmentLimit: 67,
    remainingInSegment: segments * cap - encodedLength, nonGsmCharacters: nonGsm,
  };
}

/* ------------------------------------------------------------------ */
/* Template variables                                                  */
/* ------------------------------------------------------------------ */

const VAR_RE = /\{\{\s*([\w.]+)\s*\}\}/g;

/** Distinct `{{variable}}` names used in the given texts, in first-seen order. */
export function extractVariables(...texts: (string | null | undefined)[]): string[] {
  const out: string[] = [];
  for (const t of texts) {
    if (!t) continue;
    for (const m of t.matchAll(VAR_RE)) if (!out.includes(m[1]!)) out.push(m[1]!);
  }
  return out;
}

/** Replace `{{var}}` with data[var]; unknown variables are left in place and reported. */
export function renderText(text: string, data: Record<string, string>): { text: string; missing: string[] } {
  const missing: string[] = [];
  const rendered = text.replace(VAR_RE, (whole, name: string) => {
    const v = data[name];
    if (v === undefined) {
      if (!missing.includes(name)) missing.push(name);
      return whole;
    }
    return v;
  });
  return { text: rendered, missing };
}

/** Standard variables a contact supplies to a template. */
export function contactVariables(c: Contact): Record<string, string> {
  return {
    'contact.firstName': c.firstName, 'contact.lastName': c.lastName, 'contact.name': contactName(c),
    'contact.email': c.email ?? '', 'contact.phone': c.phone ?? '', 'contact.city': c.city,
    firstName: c.firstName, lastName: c.lastName, name: contactName(c),
  };
}

/* ------------------------------------------------------------------ */
/* Consent guards (opt-out / unsubscribe)                              */
/* ------------------------------------------------------------------ */

/** Why this contact cannot be texted, or null if they can. */
export function smsBlockReason(c: Contact): string | null {
  if (c.archived) return `${contactName(c)} is archived`;
  const p = c.communicationPreferences;
  if (p.smsOptOutAt) return `${contactName(c)} opted out of SMS on ${p.smsOptOutAt.slice(0, 10)}`;
  if (!p.sms) return `${contactName(c)} has SMS turned off in their communication preferences`;
  if (!c.phone) return `${contactName(c)} has no phone number`;
  return null;
}

export function emailBlockReason(c: Contact): string | null {
  if (c.archived) return `${contactName(c)} is archived`;
  const p = c.communicationPreferences;
  if (p.emailUnsubscribedAt) return `${contactName(c)} unsubscribed from email on ${p.emailUnsubscribedAt.slice(0, 10)}`;
  if (!p.email) return `${contactName(c)} has email turned off in their communication preferences`;
  if (!c.email) return `${contactName(c)} has no email address`;
  return null;
}

export function assertCanText(c: Contact): void {
  const why = smsBlockReason(c);
  if (why) throw new ActionError('GUARD_FAILED', `Cannot send SMS: ${why}`, { contactId: c.id, channel: 'sms' });
}

export function assertCanEmail(c: Contact): asserts c is Contact & { email: string } {
  const why = emailBlockReason(c);
  if (why) throw new ActionError('GUARD_FAILED', `Cannot send email: ${why}`, { contactId: c.id, channel: 'email' });
}

/** Drafting needs a destination address but not consent (a draft never leaves the system). */
export function assertHasPhone(c: Contact): void {
  if (!c.phone) throw new ActionError('GUARD_FAILED', `${contactName(c)} has no phone number`, { contactId: c.id });
}
export function assertHasEmail(c: Contact): void {
  if (!c.email) throw new ActionError('GUARD_FAILED', `${contactName(c)} has no email address`, { contactId: c.id });
}

/* ------------------------------------------------------------------ */
/* Store helpers                                                       */
/* ------------------------------------------------------------------ */

/** Insert honouring the idempotency key; `created` is false when a previous call with the same key already made it. */
export function insertIdem<K extends EntityKey>(
  ctx: Ctx, entity: K, build: () => InsertInput<EntityTypes[K]>,
): { record: EntityTypes[K]; created: boolean } {
  const col = ctx.store.c(entity);
  const key = ctx.idempotencyKey;
  if (key !== undefined) {
    const id = ctx.store.idempotency.get(key);
    const existing = id === undefined ? undefined : col.get(id);
    if (existing) return { record: existing, created: false };
  }
  const record = col.insert(build());
  if (key !== undefined) ctx.store.idempotency.set(key, record.id);
  return { record, created: true };
}

/** Update and return the updated record (the store's Change.after is nullable only for deletes). */
export function upd<K extends EntityKey>(ctx: Ctx, entity: K, id: string, patch: Partial<EntityTypes[K]>): EntityTypes[K] {
  return ctx.store.c(entity).update(id, patch).after as EntityTypes[K];
}

/** Validates an {entity,id} reference (known entity type and existing record). */
export function assertEntityRef(ctx: Ctx, rel: { entity: string; id: string }): void {
  if (!ctx.store.has(rel.entity)) throw new ActionError('VALIDATION', `Unknown entity type ${rel.entity}`);
  ctx.store.c(rel.entity).require(rel.id);
}

export function requireActiveUser(ctx: Ctx, userId: string): EntityTypes['users'] {
  const u = ctx.store.c('users').require(userId);
  if (u.status === 'deactivated') throw new ActionError('GUARD_FAILED', `${u.name} is deactivated`, { userId });
  return u;
}

/* ------------------------------------------------------------------ */
/* Conversations                                                       */
/* ------------------------------------------------------------------ */

const lastActivity = (c: Conversation): number =>
  Math.max(Date.parse(c.createdAt), c.lastInboundAt ? Date.parse(c.lastInboundAt) : 0, c.lastOutboundAt ? Date.parse(c.lastOutboundAt) : 0);

/**
 * Thread a message belongs to. Outbound reuses the contact's most recent open thread on that channel; inbound reuses
 * the most recent thread (and touchConversation reopens it). Creates a thread when none fits.
 */
export function resolveConversation(ctx: Ctx, contactId: string, channel: Conversation['channel'], dir: 'inbound' | 'outbound'): Conversation {
  const mine = ctx.store.c('conversations').find((c) => c.contactId === contactId && c.channel === channel)
    .filter((c) => dir === 'inbound' || c.status === 'open')
    .sort((a, b) => lastActivity(b) - lastActivity(a) || b.id.localeCompare(a.id));
  if (mine[0]) return mine[0];
  const contact = ctx.store.c('contacts').require(contactId);
  const owner = contact.ownerId ? ctx.store.c('users').get(contact.ownerId) : undefined;
  return ctx.store.c('conversations').insert({
    contactId, channel, status: 'open', unread: false, ownerId: owner && owner.status === 'active' ? owner.id : null,
    lastInboundAt: null, lastOutboundAt: null, comments: [],
  });
}

/** Records a message on its thread: inbound marks it unread and reopens it; outbound marks it read (we replied). */
export function touchConversation(ctx: Ctx, conversationId: string, dir: 'inbound' | 'outbound', at: string): Conversation {
  const patch: Partial<Conversation> = dir === 'inbound'
    ? { lastInboundAt: at, unread: true, status: 'open' }
    : { lastOutboundAt: at, unread: false };
  return upd(ctx, 'conversations', conversationId, patch);
}

/* ------------------------------------------------------------------ */
/* Sending (simulated)                                                 */
/* ------------------------------------------------------------------ */

export interface SendSmsOpts {
  contact: Contact;
  body: string;
  existing?: Sms | undefined;
  conversationId?: string | null | undefined;
  /** Attach to (or create) the contact's SMS thread when the message has none. */
  attach: boolean;
}

/** Marks/creates an SMS as sent, records the outbox item and updates the thread. Callers have already run guards. */
export function sendSmsNow(ctx: Ctx, o: SendSmsOpts): Sms {
  assertCanText(o.contact);
  const now = ctx.clock.now().toISOString();
  let msg: Sms;
  let created = true;
  if (o.existing) {
    const cid = o.existing.conversationId ?? o.conversationId ?? (o.attach ? resolveConversation(ctx, o.contact.id, 'sms', 'outbound').id : null);
    msg = upd(ctx, 'smsMessages', o.existing.id, {
      conversationId: cid, status: 'sent', sentAt: now, scheduledAt: null, failureReason: null,
    });
  } else {
    const r = insertIdem(ctx, 'smsMessages', () => ({
      conversationId: o.conversationId ?? (o.attach ? resolveConversation(ctx, o.contact.id, 'sms', 'outbound').id : null),
      contactId: o.contact.id, direction: 'outbound' as const, status: 'sent' as const, body: o.body, from: BIZ_PHONE,
      to: o.contact.phone ?? '', segments: Math.max(1, segmentSms(o.body).segments), sentAt: now, scheduledAt: null,
      deliveredAt: null, failureReason: null,
    }));
    msg = r.record;
    created = r.created;
  }
  if (created) {
    emitExternal(ctx, 'sms', { messageId: msg.id, to: msg.to, segments: msg.segments });
    if (msg.conversationId) touchConversation(ctx, msg.conversationId, 'outbound', now);
  }
  return msg;
}

export interface SendEmailOpts {
  contact: Contact;
  subject: string;
  body: string;
  purpose: Email['purpose'];
  relatedEntity?: { entity: string; id: string } | null | undefined;
  existing?: Email | undefined;
  conversationId?: string | null | undefined;
  attach: boolean;
}

export function sendEmailNow(ctx: Ctx, o: SendEmailOpts): Email {
  assertCanEmail(o.contact);
  const now = ctx.clock.now().toISOString();
  const attachNow = o.attach && (o.purpose === 'general' || o.purpose === 'follow_up');
  let msg: Email;
  let created = true;
  if (o.existing) {
    const cid = o.existing.conversationId ?? o.conversationId ?? (attachNow ? resolveConversation(ctx, o.contact.id, 'email', 'outbound').id : null);
    msg = upd(ctx, 'emailMessages', o.existing.id, {
      conversationId: cid, status: 'sent', sentAt: now, scheduledAt: null, failureReason: null,
    });
  } else {
    const r = insertIdem(ctx, 'emailMessages', () => ({
      conversationId: o.conversationId ?? (attachNow ? resolveConversation(ctx, o.contact.id, 'email', 'outbound').id : null),
      contactId: o.contact.id, direction: 'outbound' as const, status: 'sent' as const, purpose: o.purpose,
      relatedEntity: o.relatedEntity ?? null, subject: o.subject, body: o.body, from: BIZ_EMAIL, to: o.contact.email ?? '',
      sentAt: now, scheduledAt: null, deliveredAt: null, failureReason: null,
    }));
    msg = r.record;
    created = r.created;
  }
  if (created) {
    emitExternal(ctx, 'email', { messageId: msg.id, to: msg.to, subject: msg.subject });
    if (msg.conversationId) touchConversation(ctx, msg.conversationId, 'outbound', now);
  }
  return msg;
}

/** Zod-safe check that an ISO instant is in the future relative to the injected clock. */
export function assertFuture(ctx: Ctx, at: string, what: string): void {
  const t = Date.parse(at);
  if (Number.isNaN(t)) throw new ActionError('VALIDATION', `${what} is not a valid date-time`);
  if (t <= ctx.clock.now().getTime()) throw new ActionError('VALIDATION', `${what} must be in the future`, { value: at });
}

/** True for a valid IANA time zone name. */
export function isTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
