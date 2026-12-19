/**
 * M13 Email. Catalog: "Prepare, send, and track email messages."
 * Nothing leaves the process: sends write an outbox item and mark the message `sent`. Sending and scheduling respect
 * the contact's communicationPreferences (emailUnsubscribedAt / email flag) and throw GUARD_FAILED.
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import {
  defineModule, getAction, searchAction, createAction, transitionAction, customAction, assertRef, eq, inList, gte, lte, derived,
} from '../factories/index.ts';
import {
  BIZ_EMAIL, assertCanEmail, assertEntityRef, assertFuture, assertHasEmail, contactName, emailBlockReason, entityRef,
  extractVariables, insertIdem, iso, resolveConversation, sendEmailNow, touchConversation, upd, type Contact, type Ctx, type Email,
} from './_shared-b.ts';

const status = z.enum(['draft', 'scheduled', 'sent', 'delivered', 'bounced', 'failed', 'cancelled']);
const purpose = z.enum(['invoice_reminder', 'follow_up', 'marketing', 'general']);
const direction = z.enum(['inbound', 'outbound']);
const subject = z.string().min(1).max(300);
const body = z.string().min(1).max(20000);

const composeFields = {
  messageId: z.string().optional().describe('existing email draft to use; omit to compose a new message'),
  contactId: z.string().optional().describe('recipient (required when composing without messageId)'),
  subject: subject.optional().describe('required when composing without messageId'),
  body: body.optional().describe('required when composing without messageId'),
  purpose: purpose.optional().describe('default general'),
  relatedEntity: entityRef.optional().describe('record this email is about, e.g. {entity:"invoices", id}'),
};

interface Resolved { contact: Contact; existing?: Email; subject: string; body: string; purpose: Email['purpose']; relatedEntity: { entity: string; id: string } | null }

function resolveCompose(ctx: Ctx, i: { messageId?: string | undefined; contactId?: string | undefined; subject?: string | undefined; body?: string | undefined; purpose?: Email['purpose'] | undefined; relatedEntity?: { entity: string; id: string } | undefined }, allowed: Email['status'][]): Resolved {
  if (i.messageId) {
    const m = assertRef(ctx.store, 'emailMessages', i.messageId);
    if (m.direction !== 'outbound') throw new ActionError('GUARD_FAILED', `Email ${m.id} is inbound and cannot be sent`);
    if (!allowed.includes(m.status)) throw new ActionError('INVALID_TRANSITION', `Email ${m.id} is ${m.status}; only ${allowed.join(' or ')} messages can be used here`, { from: m.status });
    return { contact: assertRef(ctx.store, 'contacts', m.contactId), existing: m, subject: m.subject, body: m.body, purpose: m.purpose, relatedEntity: m.relatedEntity };
  }
  if (!i.contactId || !i.subject || !i.body) throw new ActionError('VALIDATION', 'Provide messageId, or contactId, subject and body');
  if (i.relatedEntity) assertEntityRef(ctx, i.relatedEntity);
  return { contact: assertRef(ctx.store, 'contacts', i.contactId), subject: i.subject, body: i.body, purpose: i.purpose ?? 'general', relatedEntity: i.relatedEntity ?? null };
}

const emailOut = z.object({ id: z.string(), status }).passthrough();

export default defineModule({
  id: 'M13',
  key: 'email',
  name: 'Email',
  description: 'Prepare, send, and track email messages.',
  entity: 'emailMessages',
  stateMachine: { draft: ['sent', 'scheduled'], scheduled: ['sent', 'cancelled'], sent: ['delivered', 'bounced', 'failed'] },
  actions: [
    createAction({
      id: 'M13.A01', name: 'Draft email',
      description: 'Save an email to a contact as a draft (status draft). A draft is NEVER sent and does not check unsubscribe; sending it later does. Optional purpose, related record and template.',
      synonyms: ['write an email', 'prepare email', 'compose email for later', 'save email draft'],
      overlapGroup: 'draft',
      useWhen: 'Preparing an email without sending it. For text messages use Draft SMS.',
      needs: ['M01.A03', 'M14.A03'],
      entity: 'emailMessages',
      input: z.object({
        contactId: z.string().describe('contacts id'),
        subject,
        body,
        purpose: purpose.optional().describe('default general'),
        relatedEntity: entityRef.optional().describe('record this email is about, e.g. {entity:"invoices", id}'),
        templateId: z.string().optional().describe('messageTemplates id the content came from (must be an active email template)'),
      }),
      refs: { contactId: 'contacts', templateId: 'messageTemplates' },
      validate: (i, ctx) => {
        assertHasEmail(ctx.store.c('contacts').require(i.contactId));
        if (i.relatedEntity) assertEntityRef(ctx, i.relatedEntity);
        if (i.templateId) {
          const t = ctx.store.c('messageTemplates').require(i.templateId);
          if (t.channel !== 'email') throw new ActionError('GUARD_FAILED', `Template ${t.id} is an ${t.channel} template, not email`);
          if (t.archived) throw new ActionError('GUARD_FAILED', `Template ${t.id} is archived`);
        }
      },
      build: (i, ctx) => ({
        conversationId: null, contactId: i.contactId, direction: 'outbound' as const, status: 'draft' as const,
        purpose: i.purpose ?? 'general', relatedEntity: i.relatedEntity ?? null, subject: i.subject, body: i.body, from: BIZ_EMAIL,
        to: ctx.store.c('contacts').require(i.contactId).email ?? '', sentAt: null, scheduledAt: null, deliveredAt: null, failureReason: null,
      }),
    }),

    customAction({
      id: 'M13.A02', name: 'Preview email',
      description: 'Show an email as the recipient would see it (from, to, subject, body, length, unresolved {{variables}}) and whether it could be sent right now, with the blocking reason if not (unsubscribed, no address). Pass an email id, or contactId + subject + body. Saves nothing.',
      synonyms: ['see how the email looks', 'check email before sending', 'review email draft', 'email dry run'],
      overlapGroup: 'draft',
      useWhen: 'Inspecting an email before sending; nothing is written or sent.',
      needs: ['M13.A01'],
      entity: 'emailMessages',
      risk: 'read',
      input: z.object({
        messageId: z.string().optional(), contactId: z.string().optional(), subject: subject.optional(), body: body.optional(),
      }),
      output: z.object({
        from: z.string(), to: z.string(), subject: z.string(), body: z.string(), wordCount: z.number(), characterCount: z.number(),
        unresolvedVariables: z.array(z.string()), canSend: z.boolean(), blockedReason: z.string().nullable(),
      }),
      handler: (i, ctx) => {
        let contact: Contact;
        let subj: string;
        let text: string;
        if (i.messageId) {
          const m = assertRef(ctx.store, 'emailMessages', i.messageId);
          contact = assertRef(ctx.store, 'contacts', m.contactId);
          subj = m.subject;
          text = m.body;
        } else {
          if (!i.contactId || !i.subject || !i.body) throw new ActionError('VALIDATION', 'Provide messageId, or contactId, subject and body');
          contact = assertRef(ctx.store, 'contacts', i.contactId);
          subj = i.subject;
          text = i.body;
        }
        const blocked = emailBlockReason(contact);
        return {
          from: BIZ_EMAIL, to: contact.email ?? '', subject: subj, body: text, wordCount: text.split(/\s+/).filter(Boolean).length,
          characterCount: text.length, unresolvedVariables: extractVariables(subj, text), canSend: blocked === null, blockedReason: blocked,
        };
      },
    }),

    customAction({
      id: 'M13.A03', name: 'Send email',
      description: 'Send an email now, either an existing draft (messageId) or a new one (contactId + subject + body). Blocked with GUARD_FAILED if the contact unsubscribed or has no address. Marks it sent, records the outbox item and, for general/follow_up emails, updates the contact\'s email conversation.',
      synonyms: ['email this contact', 'fire off an email', 'mail them now', 'send the draft email'],
      overlapGroup: 'send',
      useWhen: 'Emailing immediately. To send later use Schedule email; for texts use Send SMS; for invoice payment reminders use Send invoice reminder.',
      needs: ['M01.A03', 'M13.A01'],
      entity: 'emailMessages',
      risk: 'external',
      input: z.object(composeFields),
      output: emailOut,
      handler: (i, ctx) => {
        const r = resolveCompose(ctx, i, ['draft', 'scheduled']);
        assertCanEmail(r.contact);
        return sendEmailNow(ctx, { contact: r.contact, subject: r.subject, body: r.body, purpose: r.purpose, relatedEntity: r.relatedEntity, existing: r.existing, attach: true });
      },
    }),

    customAction({
      id: 'M13.A04', name: 'Schedule email',
      description: 'Schedule an email for a future time (scheduledAt must be later than now), from a draft (messageId) or a new message. Blocked if the contact unsubscribed. It stays cancellable until sent.',
      synonyms: ['send email later', 'queue email for tomorrow morning', 'schedule an email', 'email them at'],
      overlapGroup: 'schedule',
      useWhen: 'Emailing at a future time. For immediate delivery use Send email; for texts use Schedule SMS.',
      needs: ['M01.A03', 'M13.A01'],
      entity: 'emailMessages',
      risk: 'external',
      input: z.object({ ...composeFields, scheduledAt: iso }),
      output: emailOut,
      handler: (i, ctx) => {
        const r = resolveCompose(ctx, i, ['draft', 'scheduled']);
        assertCanEmail(r.contact);
        assertFuture(ctx, i.scheduledAt, 'scheduledAt');
        if (r.existing) return upd(ctx, 'emailMessages', r.existing.id, { status: 'scheduled', scheduledAt: i.scheduledAt });
        return insertIdem(ctx, 'emailMessages', () => ({
          conversationId: null, contactId: r.contact.id, direction: 'outbound' as const, status: 'scheduled' as const, purpose: r.purpose,
          relatedEntity: r.relatedEntity, subject: r.subject, body: r.body, from: BIZ_EMAIL, to: r.contact.email ?? '',
          sentAt: null, scheduledAt: i.scheduledAt, deliveredAt: null, failureReason: null,
        })).record;
      },
    }),

    transitionAction({
      id: 'M13.A05', name: 'Cancel scheduled email',
      description: 'Cancel an email that is still scheduled. Only works while the status is scheduled; sent or draft emails cannot be cancelled.',
      synonyms: ['unschedule email', 'stop the scheduled email', 'do not send that email'],
      overlapGroup: 'cancel',
      useWhen: 'The thing to cancel is a scheduled email. For a scheduled text use Cancel scheduled SMS.',
      needs: ['M13.A07'],
      entity: 'emailMessages', to: 'cancelled', from: ['scheduled'], risk: 'destructive',
    }),

    getAction({
      id: 'M13.A06', name: 'Get email details',
      description: 'Fetch one email by id: subject, body, direction, purpose, related record, status and timestamps.',
      synonyms: ['show this email', 'open email', 'email info'],
      overlapGroup: 'get',
      useWhen: 'You have an email id. For delivery state only use Get email delivery status.',
      entity: 'emailMessages',
    }),

    searchAction({
      id: 'M13.A07', name: 'Search email messages',
      description: 'Find emails by subject/body text, contacts, direction, statuses, purpose, related record ids (e.g. an invoice) or sent window (sentFrom/sentTo). Use it to check what was already sent, e.g. which customers already got a reminder or follow-up in a period.',
      synonyms: ['list emails', 'find emails sent to', 'emails about invoice', 'scheduled emails', 'check who already got an email', 'email history for a customer'],
      overlapGroup: 'search',
      useWhen: 'Looking for emails. For texts use Search SMS messages; for threads use Search conversations.',
      needs: ['M01.A03'],
      entity: 'emailMessages',
      textFields: ['subject', 'body'],
      filters: {
        contactIds: inList('contactId', z.array(z.string())),
        conversationIds: inList('conversationId', z.array(z.string())),
        direction: eq('direction', direction),
        statuses: inList('status', z.array(status)),
        purpose: eq('purpose', purpose),
        relatedEntityIds: derived(z.array(z.string()), (rec, ids) => {
          const rel = rec.relatedEntity as { id?: string } | null;
          return !!rel?.id && ids.includes(rel.id);
        }),
        sentFrom: gte('sentAt', iso),
        sentTo: lte('sentAt', iso),
      },
      defaultSort: (a, b) => (b.sentAt ?? b.createdAt).localeCompare(a.sentAt ?? a.createdAt) || a.id.localeCompare(b.id),
    }),

    customAction({
      id: 'M13.A08', name: 'Get email delivery status',
      description: 'Report where an email is in its lifecycle: draft, scheduled (with time), sent, delivered, bounced or failed (with reason), cancelled. Reads stored status only.',
      synonyms: ['was the email delivered', 'did the email bounce', 'email delivery state'],
      needs: ['M13.A07'],
      entity: 'emailMessages',
      risk: 'read',
      input: z.object({ id: z.string() }),
      output: z.object({
        id: z.string(), status, delivered: z.boolean(), bounced: z.boolean(), sentAt: z.string().nullable(), scheduledAt: z.string().nullable(),
        deliveredAt: z.string().nullable(), failureReason: z.string().nullable(),
      }),
      handler: (i, ctx) => {
        const m = assertRef(ctx.store, 'emailMessages', i.id);
        return {
          id: m.id, status: m.status, delivered: m.status === 'delivered', bounced: m.status === 'bounced', sentAt: m.sentAt,
          scheduledAt: m.scheduledAt, deliveredAt: m.deliveredAt, failureReason: m.failureReason,
        };
      },
    }),

    customAction({
      id: 'M13.A09', name: 'Receive simulated inbound email',
      description: 'Simulate a contact emailing us: stores an inbound message (status delivered) and updates the contact\'s email conversation (lastInboundAt = now, marked unread, reopened if closed; created if none). No real network.',
      synonyms: ['simulate a reply email', 'pretend the contact wrote back', 'fake incoming email', 'test inbound email'],
      needs: ['M01.A03'],
      entity: 'emailMessages',
      risk: 'write',
      input: z.object({ contactId: z.string(), subject, body, inReplyToId: z.string().optional().describe('emailMessages id this replies to; its thread is used') }),
      output: z.object({ message: z.object({ id: z.string() }).passthrough(), conversation: z.object({ id: z.string() }).passthrough() }),
      handler: (i, ctx) => {
        const contact = assertRef(ctx.store, 'contacts', i.contactId);
        assertHasEmail(contact);
        let convId: string | null = null;
        if (i.inReplyToId) {
          const orig = assertRef(ctx.store, 'emailMessages', i.inReplyToId);
          if (orig.contactId !== contact.id) throw new ActionError('VALIDATION', `Email ${orig.id} was not exchanged with this contact`);
          convId = orig.conversationId;
        }
        const conv = convId ? assertRef(ctx.store, 'conversations', convId) : resolveConversation(ctx, contact.id, 'email', 'inbound');
        const now = ctx.clock.now().toISOString();
        const { record, created } = insertIdem(ctx, 'emailMessages', () => ({
          conversationId: conv.id, contactId: contact.id, direction: 'inbound' as const, status: 'delivered' as const, purpose: 'general' as const,
          relatedEntity: null, subject: i.subject, body: i.body, from: contact.email ?? '', to: BIZ_EMAIL, sentAt: now, scheduledAt: null,
          deliveredAt: now, failureReason: null,
        }));
        const conversation = created ? touchConversation(ctx, conv.id, 'inbound', now) : assertRef(ctx.store, 'conversations', conv.id);
        return { message: record, conversation };
      },
    }),

    customAction({
      id: 'M13.A10', name: 'Record email unsubscribe',
      description: 'Record that a contact unsubscribed from email: sets emailUnsubscribedAt = now and the email preference off, and cancels their still-scheduled emails. After this, Send email and Schedule email to them fail with GUARD_FAILED.',
      synonyms: ['unsubscribe contact from email', 'contact clicked unsubscribe', 'stop emailing this person', 'mark email opted out'],
      needs: ['M01.A03'],
      entity: 'contacts',
      risk: 'write',
      input: z.object({ contactId: z.string() }),
      output: z.object({ contact: z.object({ id: z.string() }).passthrough(), cancelledScheduledEmails: z.number() }),
      handler: (i, ctx) => {
        const contact = assertRef(ctx.store, 'contacts', i.contactId);
        if (contact.communicationPreferences.emailUnsubscribedAt) {
          throw new ActionError('CONFLICT', `${contactName(contact)} already unsubscribed from email on ${contact.communicationPreferences.emailUnsubscribedAt.slice(0, 10)}`);
        }
        const now = ctx.clock.now().toISOString();
        const updated = upd(ctx, 'contacts', contact.id, {
          communicationPreferences: { ...contact.communicationPreferences, email: false, emailUnsubscribedAt: now },
        });
        const pending = ctx.store.c('emailMessages').find((m) => m.contactId === contact.id && m.direction === 'outbound' && m.status === 'scheduled');
        for (const m of pending) ctx.store.c('emailMessages').update(m.id, { status: 'cancelled', failureReason: 'recipient_unsubscribed' });
        return { contact: updated, cancelledScheduledEmails: pending.length };
      },
    }),
  ],
});
