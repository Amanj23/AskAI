/**
 * M12 SMS. Catalog: "Prepare, send, and track text messages."
 * Nothing leaves the process: sends write an outbox item and mark the message `sent`. Sending and scheduling respect
 * the contact's communicationPreferences (smsOptOutAt / sms flag) and throw GUARD_FAILED.
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import {
  defineModule, getAction, searchAction, createAction, transitionAction, customAction, assertRef, eq, inList, gte, lte,
} from '../factories/index.ts';
import {
  BIZ_PHONE, assertCanText, assertFuture, assertHasPhone, contactName, iso, insertIdem, resolveConversation, segmentSms,
  sendSmsNow, touchConversation, upd, type Contact, type Ctx, type Sms,
} from './_shared-b.ts';

const status = z.enum(['draft', 'scheduled', 'queued', 'sent', 'delivered', 'failed', 'cancelled', 'received']);
const direction = z.enum(['inbound', 'outbound']);
const body = z.string().min(1).max(1600);

const segmentationOut = z.object({
  encoding: z.enum(['GSM-7', 'UCS-2']), characters: z.number(), encodedLength: z.number(), segments: z.number(),
  singleLimit: z.number(), perSegmentLimit: z.number(), remainingInSegment: z.number(), nonGsmCharacters: z.array(z.string()),
});

/** Compose input shared by Send and Schedule: either an existing draft/scheduled message, or a fresh contact + body. */
const composeFields = {
  messageId: z.string().optional().describe('existing SMS draft to send; omit to compose a new message'),
  contactId: z.string().optional().describe('recipient (required when composing without messageId)'),
  body: body.optional().describe('text (required when composing without messageId)'),
  conversationId: z.string().optional().describe('thread to attach to; default is the contact\'s open SMS thread'),
};

interface Resolved { contact: Contact; existing?: Sms; body: string }

function resolveCompose(ctx: Ctx, i: { messageId?: string | undefined; contactId?: string | undefined; body?: string | undefined; conversationId?: string | undefined }, allowed: Sms['status'][]): Resolved {
  if (i.conversationId) assertRef(ctx.store, 'conversations', i.conversationId);
  if (i.messageId) {
    const m = assertRef(ctx.store, 'smsMessages', i.messageId);
    if (m.direction !== 'outbound') throw new ActionError('GUARD_FAILED', `SMS ${m.id} is inbound and cannot be sent`);
    if (!allowed.includes(m.status)) throw new ActionError('INVALID_TRANSITION', `SMS ${m.id} is ${m.status}; only ${allowed.join(' or ')} messages can be used here`, { from: m.status });
    return { contact: assertRef(ctx.store, 'contacts', m.contactId), existing: m, body: m.body };
  }
  if (!i.contactId || !i.body) throw new ActionError('VALIDATION', 'Provide messageId, or contactId and body');
  return { contact: assertRef(ctx.store, 'contacts', i.contactId), body: i.body };
}

const smsOut = z.object({ id: z.string(), status }).passthrough();

export default defineModule({
  id: 'M12',
  key: 'sms',
  name: 'SMS',
  description: 'Prepare, send, and track text messages.',
  entity: 'smsMessages',
  stateMachine: {
    draft: ['sent', 'scheduled'], scheduled: ['sent', 'cancelled'], sent: ['delivered', 'failed'], queued: ['sent', 'failed'],
  },
  actions: [
    createAction({
      id: 'M12.A01', name: 'Draft SMS',
      description: 'Save a text message to a contact as a draft. A draft is never sent and does not check opt-out; sending it later does.',
      synonyms: ['write a text', 'prepare an SMS', 'compose text message', 'save text for later'],
      overlapGroup: 'draft',
      useWhen: 'Preparing a text without sending it. For email use Draft email.',
      needs: ['M01.A03'],
      entity: 'smsMessages',
      input: z.object({
        contactId: z.string().describe('contacts id'),
        body,
        conversationId: z.string().optional().describe('conversations id (must belong to the same contact)'),
      }),
      refs: { contactId: 'contacts', conversationId: 'conversations' },
      validate: (i, ctx) => {
        assertHasPhone(ctx.store.c('contacts').require(i.contactId));
        if (i.conversationId) {
          const conv = ctx.store.c('conversations').require(i.conversationId);
          if (conv.contactId !== i.contactId) throw new ActionError('VALIDATION', `Conversation ${conv.id} belongs to a different contact`);
        }
      },
      build: (i, ctx) => ({
        conversationId: i.conversationId ?? null, contactId: i.contactId, direction: 'outbound' as const, status: 'draft' as const,
        body: i.body, from: BIZ_PHONE, to: ctx.store.c('contacts').require(i.contactId).phone ?? '',
        segments: Math.max(1, segmentSms(i.body).segments), sentAt: null, scheduledAt: null, deliveredAt: null, failureReason: null,
      }),
    }),

    customAction({
      id: 'M12.A02', name: 'Preview SMS segmentation',
      description: 'Show how a text will be split: encoding (GSM-7 = 160 chars per single message, 153 per part when concatenated; any emoji or non-GSM character switches to UCS-2 = 70 / 67), segment count and characters left. Pass body text or the id of an existing SMS.',
      synonyms: ['how many segments', 'check SMS length', 'will this text be split', 'sms character count'],
      overlapGroup: 'draft',
      useWhen: 'Checking length, encoding or segment count of a text. Nothing is saved or sent.',
      entity: 'smsMessages',
      risk: 'read',
      input: z.object({ body: z.string().max(1600).optional(), messageId: z.string().optional().describe('smsMessages id to measure') }),
      output: segmentationOut.extend({ messageId: z.string().nullable(), body: z.string() }),
      handler: (i, ctx) => {
        let text = i.body;
        let messageId: string | null = null;
        if (i.messageId) {
          const m = assertRef(ctx.store, 'smsMessages', i.messageId);
          text = m.body;
          messageId = m.id;
        }
        if (text === undefined) throw new ActionError('VALIDATION', 'Provide body or messageId');
        return { ...segmentSms(text), messageId, body: text };
      },
    }),

    customAction({
      id: 'M12.A03', name: 'Send SMS',
      description: 'Send a text now, either an existing draft (messageId) or a new message (contactId + body). Blocked with GUARD_FAILED if the contact opted out of SMS or has no phone. Marks it sent, records the outbox item and updates the contact\'s SMS conversation.',
      synonyms: ['text this contact', 'send a text message', 'shoot over an SMS', 'text them now'],
      overlapGroup: 'send',
      useWhen: 'Texting immediately. To send later use Schedule SMS; for email use Send email.',
      needs: ['M01.A03', 'M12.A01'],
      entity: 'smsMessages',
      risk: 'external',
      input: z.object(composeFields),
      output: smsOut,
      handler: (i, ctx) => {
        const r = resolveCompose(ctx, i, ['draft', 'scheduled']);
        assertCanText(r.contact);
        return sendSmsNow(ctx, { contact: r.contact, body: r.body, existing: r.existing, conversationId: i.conversationId, attach: true });
      },
    }),

    customAction({
      id: 'M12.A04', name: 'Schedule SMS',
      description: 'Schedule a text for a future time (scheduledAt must be later than now), from a draft (messageId) or a new message (contactId + body). Blocked if the contact opted out. It stays cancellable until it is sent.',
      synonyms: ['send text later', 'queue a text for tomorrow', 'schedule a text message', 'text them at'],
      overlapGroup: 'schedule',
      useWhen: 'Texting at a future time. For immediate delivery use Send SMS; for email use Schedule email.',
      needs: ['M01.A03', 'M12.A01'],
      entity: 'smsMessages',
      risk: 'external',
      input: z.object({ ...composeFields, scheduledAt: iso }),
      output: smsOut,
      handler: (i, ctx) => {
        const r = resolveCompose(ctx, i, ['draft', 'scheduled']);
        assertCanText(r.contact);
        assertFuture(ctx, i.scheduledAt, 'scheduledAt');
        if (r.existing) {
          return upd(ctx, 'smsMessages', r.existing.id, { status: 'scheduled', scheduledAt: i.scheduledAt });
        }
        return insertIdem(ctx, 'smsMessages', () => ({
          conversationId: i.conversationId ?? null, contactId: r.contact.id, direction: 'outbound' as const, status: 'scheduled' as const,
          body: r.body, from: BIZ_PHONE, to: r.contact.phone ?? '', segments: Math.max(1, segmentSms(r.body).segments),
          sentAt: null, scheduledAt: i.scheduledAt, deliveredAt: null, failureReason: null,
        })).record;
      },
    }),

    transitionAction({
      id: 'M12.A05', name: 'Cancel scheduled SMS',
      description: 'Cancel a text that is still scheduled. Only works while the status is scheduled; sent, delivered or draft messages cannot be cancelled.',
      synonyms: ['unschedule text', 'stop the scheduled text', 'do not send that text'],
      overlapGroup: 'cancel',
      useWhen: 'The thing to cancel is a scheduled text. For a scheduled email use Cancel scheduled email.',
      needs: ['M12.A07'],
      entity: 'smsMessages', to: 'cancelled', from: ['scheduled'], risk: 'destructive',
    }),

    getAction({
      id: 'M12.A06', name: 'Get SMS details',
      description: 'Fetch one text message by id: body, direction, status, segments, timestamps and failure reason.',
      synonyms: ['show this text', 'open SMS', 'text message info'],
      overlapGroup: 'get',
      useWhen: 'You have an SMS id. For delivery state only use Get SMS delivery status.',
      entity: 'smsMessages',
    }),

    searchAction({
      id: 'M12.A07', name: 'Search SMS messages',
      description: 'Find text messages by body text, contact, conversation, direction, status or sent window.',
      synonyms: ['list texts', 'find text messages', 'texts sent to', 'scheduled texts'],
      overlapGroup: 'search',
      useWhen: 'Looking for text messages. For email use Search email messages; for threads use Search conversations.',
      needs: ['M01.A03'],
      entity: 'smsMessages',
      textFields: ['body'],
      filters: {
        contactIds: inList('contactId', z.array(z.string())),
        conversationIds: inList('conversationId', z.array(z.string())),
        direction: eq('direction', direction),
        statuses: inList('status', z.array(status)),
        sentFrom: gte('sentAt', iso),
        sentTo: lte('sentAt', iso),
        scheduledFrom: gte('scheduledAt', iso),
        scheduledTo: lte('scheduledAt', iso),
      },
      defaultSort: (a, b) => (b.sentAt ?? b.createdAt).localeCompare(a.sentAt ?? a.createdAt) || a.id.localeCompare(b.id),
    }),

    customAction({
      id: 'M12.A08', name: 'Get SMS delivery status',
      description: 'Report where a text is in its lifecycle: draft, scheduled (with time), sent, delivered, failed (with reason), cancelled or received. Reads stored status only.',
      synonyms: ['was the text delivered', 'did the SMS go through', 'text delivery state'],
      needs: ['M12.A07'],
      entity: 'smsMessages',
      risk: 'read',
      input: z.object({ id: z.string() }),
      output: z.object({
        id: z.string(), status, delivered: z.boolean(), failed: z.boolean(), segments: z.number(), sentAt: z.string().nullable(),
        scheduledAt: z.string().nullable(), deliveredAt: z.string().nullable(), failureReason: z.string().nullable(),
      }),
      handler: (i, ctx) => {
        const m = assertRef(ctx.store, 'smsMessages', i.id);
        return {
          id: m.id, status: m.status, delivered: m.status === 'delivered', failed: m.status === 'failed', segments: m.segments,
          sentAt: m.sentAt, scheduledAt: m.scheduledAt, deliveredAt: m.deliveredAt, failureReason: m.failureReason,
        };
      },
    }),

    customAction({
      id: 'M12.A09', name: 'Receive simulated inbound SMS',
      description: 'Simulate a contact texting us: stores an inbound message (status received) and updates the contact\'s SMS conversation (lastInboundAt = now, marked unread, reopened if closed; created if none). No real network.',
      synonyms: ['simulate a reply text', 'pretend the contact texted back', 'fake inbound text', 'test incoming SMS'],
      needs: ['M01.A03'],
      entity: 'smsMessages',
      risk: 'write',
      input: z.object({ contactId: z.string(), body }),
      output: z.object({ message: z.object({ id: z.string() }).passthrough(), conversation: z.object({ id: z.string() }).passthrough() }),
      handler: (i, ctx) => {
        const contact = assertRef(ctx.store, 'contacts', i.contactId);
        assertHasPhone(contact);
        const now = ctx.clock.now().toISOString();
        const conv = resolveConversation(ctx, contact.id, 'sms', 'inbound');
        const { record, created } = insertIdem(ctx, 'smsMessages', () => ({
          conversationId: conv.id, contactId: contact.id, direction: 'inbound' as const, status: 'received' as const, body: i.body,
          from: contact.phone ?? '', to: BIZ_PHONE, segments: Math.max(1, segmentSms(i.body).segments), sentAt: now, scheduledAt: null,
          deliveredAt: null, failureReason: null,
        }));
        const conversation = created ? touchConversation(ctx, conv.id, 'inbound', now) : assertRef(ctx.store, 'conversations', conv.id);
        return { message: record, conversation };
      },
    }),

    customAction({
      id: 'M12.A10', name: 'Record SMS opt-out',
      description: 'Record that a contact opted out of SMS: sets smsOptOutAt = now and turns SMS preference off, and cancels their still-scheduled texts. After this, Send SMS and Schedule SMS to them fail with GUARD_FAILED.',
      synonyms: ['contact replied STOP', 'unsubscribe from texts', 'do not text this person', 'mark sms opted out'],
      needs: ['M01.A03'],
      entity: 'contacts',
      risk: 'write',
      input: z.object({ contactId: z.string() }),
      output: z.object({ contact: z.object({ id: z.string() }).passthrough(), cancelledScheduledSms: z.number() }),
      handler: (i, ctx) => {
        const contact = assertRef(ctx.store, 'contacts', i.contactId);
        if (contact.communicationPreferences.smsOptOutAt) {
          throw new ActionError('CONFLICT', `${contactName(contact)} already opted out of SMS on ${contact.communicationPreferences.smsOptOutAt.slice(0, 10)}`);
        }
        const now = ctx.clock.now().toISOString();
        const updated = upd(ctx, 'contacts', contact.id, {
          communicationPreferences: { ...contact.communicationPreferences, sms: false, smsOptOutAt: now },
        });
        const pending = ctx.store.c('smsMessages').find((m) => m.contactId === contact.id && m.status === 'scheduled');
        for (const m of pending) ctx.store.c('smsMessages').update(m.id, { status: 'cancelled', failureReason: 'recipient_opted_out' });
        return { contact: updated, cancelledScheduledSms: pending.length };
      },
    }),
  ],
});
