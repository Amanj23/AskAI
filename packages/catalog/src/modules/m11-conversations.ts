/**
 * M11 Conversations. Catalog: "Manage conversation threads across channels."
 * A conversation is a per-contact, per-channel thread; sms/email messages point at it via conversationId.
 * lastInboundAt / lastOutboundAt / unread are maintained by the SMS and Email modules when messages arrive or leave.
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import {
  defineModule, getAction, searchAction, patchAction, transitionAction, customAction, assertRef, eq, inList, gte, lte, derived,
} from '../factories/index.ts';
import { contactName, iso, requireActiveUser, upd } from './_shared-b.ts';

const status = z.enum(['open', 'closed']);
const channel = z.enum(['sms', 'email', 'chat']);

export default defineModule({
  id: 'M11',
  key: 'conversations',
  name: 'Conversations',
  description: 'Manage conversation threads across channels.',
  entity: 'conversations',
  stateMachine: { open: ['closed'], closed: ['open'] },
  actions: [
    getAction({
      id: 'M11.A01', name: 'Get conversation',
      description: 'Fetch one conversation thread by id: contact, channel, status, owner, unread flag, last inbound/outbound times and internal comments.',
      synonyms: ['open conversation', 'show thread', 'conversation details'],
      overlapGroup: 'get',
      useWhen: 'You have a conversation id. For the messages inside use Summarize conversation history, Get SMS details or Get email details.',
      entity: 'conversations',
    }),

    searchAction({
      id: 'M11.A02', name: 'Search conversations',
      description: 'Find conversation threads by contact, channel, status, owner, unread, unassigned or last-inbound window.',
      synonyms: ['list conversations', 'find threads', 'unread inbox', 'my open chats'],
      overlapGroup: 'search',
      useWhen: 'Browsing threads. For threads still waiting on our reply use List unanswered conversations; for individual texts or emails use Search SMS messages / Search email messages.',
      needs: ['M01.A03', 'M48.A03'],
      entity: 'conversations',
      textFields: ['id'],
      filters: {
        contactIds: inList('contactId', z.array(z.string())),
        channel: eq('channel', channel),
        channels: inList('channel', z.array(channel)),
        status: eq('status', status),
        ownerIds: inList('ownerId', z.array(z.string())),
        unread: eq('unread', z.boolean()),
        unassigned: derived(z.boolean().describe('true = no owner'), (rec, v) => (rec.ownerId === null) === v),
        lastInboundFrom: gte('lastInboundAt', iso),
        lastInboundTo: lte('lastInboundAt', iso),
      },
      defaultSort: (a, b) => (b.lastInboundAt ?? b.createdAt).localeCompare(a.lastInboundAt ?? a.createdAt) || a.id.localeCompare(b.id),
    }),

    patchAction({
      id: 'M11.A03', name: 'Assign conversation owner',
      description: 'Set which active user owns a conversation thread.',
      synonyms: ['assign thread to', 'give this chat to', 'reassign conversation', 'hand over conversation'],
      overlapGroup: 'assign_owner',
      useWhen: 'The record is a conversation thread. For tasks, leads, contacts, opportunities or tickets use that module\'s assign action.',
      needs: ['M48.A03'],
      kind: 'link',
      entity: 'conversations',
      input: z.object({ id: z.string(), ownerId: z.string() }),
      refs: { ownerId: 'users' },
      guard: (_c, i, ctx) => { requireActiveUser(ctx, i.ownerId); },
      apply: (_c, i) => ({ ownerId: i.ownerId }),
    }),

    patchAction({
      id: 'M11.A04', name: 'Mark conversation read',
      description: 'Clear the unread flag on a conversation. Safe to repeat: marking an already-read thread leaves it read.',
      synonyms: ['mark as read', 'clear unread', 'read this thread'],
      entity: 'conversations',
      input: z.object({ id: z.string() }),
      apply: () => ({ unread: false }),
    }),

    patchAction({
      id: 'M11.A05', name: 'Mark conversation unread',
      description: 'Flag a conversation as unread so it shows up for follow-up. Safe to repeat.',
      synonyms: ['mark as unread', 'flag for later', 'set unread'],
      entity: 'conversations',
      input: z.object({ id: z.string() }),
      apply: () => ({ unread: true }),
    }),

    transitionAction({
      id: 'M11.A06', name: 'Close conversation',
      description: 'Close an open conversation thread. It stays searchable, can be reopened, and reopens by itself if the contact replies.',
      synonyms: ['resolve conversation', 'end thread', 'archive chat', 'mark conversation done'],
      overlapGroup: 'status',
      useWhen: 'Finishing a conversation thread (not closing a ticket or a task).',
      entity: 'conversations', to: 'closed', from: ['open'],
    }),

    transitionAction({
      id: 'M11.A07', name: 'Reopen conversation',
      description: 'Reopen a closed conversation thread.',
      synonyms: ['unclose thread', 'restart conversation', 'bring back conversation'],
      overlapGroup: 'status',
      useWhen: 'Bringing a closed conversation thread back to open.',
      entity: 'conversations', to: 'open', from: ['closed'],
    }),

    customAction({
      id: 'M11.A08', name: 'Add internal comment',
      description: 'Add a private team-only comment to a conversation thread. Comments are never sent to the contact. Author defaults to the acting user.',
      synonyms: ['leave internal note on thread', 'comment on conversation', 'team note on chat'],
      overlapGroup: 'create',
      useWhen: 'A private comment on a conversation thread. For a CRM note on a contact use Create note; for a message to the contact use Send SMS / Send email.',
      needs: ['M11.A02'],
      entity: 'conversations',
      risk: 'write',
      input: z.object({ id: z.string(), body: z.string().min(1).max(2000), authorId: z.string().optional().describe('users id; defaults to the acting user') }),
      output: z.object({ id: z.string(), comments: z.array(z.object({ id: z.string(), authorId: z.string(), body: z.string(), at: z.string() })) }).passthrough(),
      handler: (input, ctx) => {
        const conv = assertRef(ctx.store, 'conversations', input.id);
        const authorId = input.authorId ?? ctx.actor.userId;
        const author = assertRef(ctx.store, 'users', authorId);
        if (author.status === 'deactivated') throw new ActionError('GUARD_FAILED', `${author.name} is deactivated and cannot comment`);
        const next = conv.comments.reduce((n, c) => Math.max(n, Number(/(\d+)$/.exec(c.id)?.[1] ?? 0)), 0) + 1;
        const comment = { id: `cm_${next}`, authorId, body: input.body, at: ctx.clock.now().toISOString() };
        return upd(ctx, 'conversations', conv.id, { comments: [...conv.comments, comment] });
      },
    }),

    customAction({
      id: 'M11.A09', name: 'Summarize conversation history',
      description: 'Summarize a thread from its stored messages: counts per direction, first/last message times, who spoke last, whether we still owe a reply, plus the five most recent message snippets. Deterministic extract, not generated text.',
      synonyms: ['recap this thread', 'what was said in this conversation', 'conversation history', 'catch me up on this chat'],
      needs: ['M11.A02'],
      entity: 'conversations',
      risk: 'read',
      input: z.object({ id: z.string() }),
      output: z.object({
        conversationId: z.string(), contactName: z.string(), channel: channel, status, messageCount: z.number(),
        inboundCount: z.number(), outboundCount: z.number(), commentCount: z.number(),
        firstMessageAt: z.string().nullable(), lastMessageAt: z.string().nullable(),
        lastDirection: z.enum(['inbound', 'outbound']).nullable(), awaitingOurReply: z.boolean(),
        recent: z.array(z.object({ direction: z.string(), at: z.string(), snippet: z.string() })),
        summary: z.string(),
      }),
      handler: (input, ctx) => {
        const conv = assertRef(ctx.store, 'conversations', input.id);
        const contact = assertRef(ctx.store, 'contacts', conv.contactId);
        const rows: { direction: 'inbound' | 'outbound'; at: string; text: string }[] = [];
        if (conv.channel === 'sms') {
          for (const m of ctx.store.c('smsMessages').find((x) => x.conversationId === conv.id)) {
            const at = m.sentAt ?? m.createdAt;
            rows.push({ direction: m.direction, at, text: m.body });
          }
        } else if (conv.channel === 'email') {
          for (const m of ctx.store.c('emailMessages').find((x) => x.conversationId === conv.id)) {
            rows.push({ direction: m.direction, at: m.sentAt ?? m.createdAt, text: `${m.subject}: ${m.body}` });
          }
        }
        rows.sort((a, b) => a.at.localeCompare(b.at));
        const inboundCount = rows.filter((r) => r.direction === 'inbound').length;
        const last = rows[rows.length - 1] ?? null;
        const awaiting = conv.status === 'open' && conv.lastInboundAt !== null && (conv.lastOutboundAt === null || Date.parse(conv.lastOutboundAt) < Date.parse(conv.lastInboundAt));
        const name = contactName(contact);
        const summary = rows.length === 0
          ? `${conv.channel} thread with ${name}: no stored messages${conv.channel === 'chat' ? ' (chat transcripts are not kept)' : ''}; ${conv.status}.`
          : `${conv.channel} thread with ${name}: ${rows.length} messages (${inboundCount} from them, ${rows.length - inboundCount} from us), `
            + `last ${last!.direction} on ${last!.at.slice(0, 10)}; ${conv.status}${awaiting ? ', awaiting our reply' : ''}.`;
        return {
          conversationId: conv.id, contactName: name, channel: conv.channel, status: conv.status, messageCount: rows.length,
          inboundCount, outboundCount: rows.length - inboundCount, commentCount: conv.comments.length,
          firstMessageAt: rows[0]?.at ?? null, lastMessageAt: last?.at ?? null, lastDirection: last?.direction ?? null, awaitingOurReply: awaiting,
          recent: rows.slice(-5).map((r) => ({ direction: r.direction, at: r.at, snippet: r.text.slice(0, 140) })),
          summary,
        };
      },
    }),

    customAction({
      id: 'M11.A10', name: 'List unanswered conversations',
      description: 'Open conversations whose latest message is inbound with no outbound after it (lastInboundAt is set and lastOutboundAt is empty or earlier). Optional ownerId and olderThanHours (waiting at least that many hours). Oldest-waiting first; each item adds waitingHours and contactName.',
      synonyms: ['conversations waiting for reply', 'threads we have not answered', 'unreplied messages', 'who is waiting on us'],
      overlapGroup: 'search',
      useWhen: 'Finding threads where the customer spoke last and we have not replied. For general thread browsing use Search conversations.',
      needs: ['M48.A03'],
      entity: 'conversations',
      risk: 'read',
      input: z.object({
        ownerId: z.string().optional().describe('users id'),
        olderThanHours: z.number().min(0).max(24 * 365).optional().describe('only threads waiting at least this many hours'),
        limit: z.number().int().min(1).max(200).default(25),
        offset: z.number().int().min(0).default(0),
      }),
      output: z.object({ items: z.array(z.object({ id: z.string() }).passthrough()), total: z.number() }),
      handler: (input, ctx) => {
        if (input.ownerId) assertRef(ctx.store, 'users', input.ownerId);
        const now = ctx.clock.now().getTime();
        const rows = ctx.store.c('conversations').find((c) => {
          if (c.status !== 'open' || c.lastInboundAt === null) return false;
          if (c.lastOutboundAt !== null && Date.parse(c.lastOutboundAt) >= Date.parse(c.lastInboundAt)) return false;
          if (input.ownerId && c.ownerId !== input.ownerId) return false;
          if (input.olderThanHours !== undefined && now - Date.parse(c.lastInboundAt) < input.olderThanHours * 3_600_000) return false;
          return true;
        }).sort((a, b) => a.lastInboundAt!.localeCompare(b.lastInboundAt!) || a.id.localeCompare(b.id));
        const items = rows.slice(input.offset, input.offset + input.limit).map((c) => {
          const contact = ctx.store.c('contacts').get(c.contactId);
          return { ...c, contactName: contact ? contactName(contact) : null, waitingHours: Math.floor((now - Date.parse(c.lastInboundAt!)) / 3_600_000) };
        });
        return { items, total: rows.length };
      },
    }),
  ],
});
