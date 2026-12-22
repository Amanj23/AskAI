/**
 * M45 Reviews. Catalog: "Collect and respond to customer reviews."
 * Review request lifecycle: draft -> sent (external, once) -> completed (when a review is recorded against it) | cancelled (only while unsent).
 * Review response lifecycle: none -> draft -> published (external).
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import { ENTITIES } from '@askai/store';
import {
  defineModule, getAction, searchAction, createAction, patchAction, transitionAction, customAction,
  eq, inList, gte, lte, derived, assertRef, emitExternal,
} from '../factories/index.ts';

const iso = z.string().describe('ISO-8601 date-time');
const channel = z.enum(['sms', 'email']);
const reqStatus = z.enum(['draft', 'sent', 'cancelled', 'completed']);
const source = z.enum(['google', 'facebook', 'yelp', 'direct']);
const respStatus = z.enum(['none', 'draft', 'published']);
const rating = z.number().int().min(1).max(5);

export default defineModule({
  id: 'M45',
  key: 'reviews',
  name: 'Reviews',
  description: 'Collect and respond to customer reviews.',
  entity: 'reviews',
  actions: [
    createAction({
      id: 'M45.A01', name: 'Create review request',
      description: 'Prepare a review request (draft) for a contact over SMS or email. The contact needs that channel (phone or email) and must not have another open request. Nothing is sent until Send review request.',
      synonyms: ['ask customer for a review', 'new review invite', 'prepare review ask', 'request feedback from contact'],
      overlapGroup: 'create',
      useWhen: 'Preparing a review request. To send it use Send review request; to log a received review use Record simulated customer review.',
      needs: ['M01.A03'],
      entity: 'reviewRequests',
      input: z.object({ contactId: z.string(), channel }),
      refs: { contactId: 'contacts' },
      validate: (i, ctx) => {
        const c = assertRef(ctx.store, 'contacts', i.contactId);
        if (c.archived || c.mergedIntoId) throw new ActionError('GUARD_FAILED', `Contact ${c.id} is archived or merged`);
        if (i.channel === 'sms' && !c.phone) throw new ActionError('GUARD_FAILED', `Contact ${c.id} has no phone number`);
        if (i.channel === 'email' && !c.email) throw new ActionError('GUARD_FAILED', `Contact ${c.id} has no email address`);
        const open = ctx.store.c('reviewRequests').find((r) => r.contactId === i.contactId && (r.status === 'draft' || r.status === 'sent'));
        if (open.length > 0) throw new ActionError('CONFLICT', `Contact ${i.contactId} already has an open review request (${open[0]!.id})`);
      },
      build: (i) => ({ contactId: i.contactId, channel: i.channel, status: 'draft' as const, sentAt: null }),
    }),

    customAction({
      id: 'M45.A02', name: 'Send review request',
      description: 'Send a drafted review request to the contact over its channel (simulated outbox). External: the customer is contacted. A request can be sent only once, and respects the contact\'s SMS/email opt-out.',
      synonyms: ['send review ask', 'text customer for review', 'email review invite', 'dispatch review request'],
      overlapGroup: 'send',
      useWhen: 'Sending a review request. For generic emails use M13, for texts use M12.',
      needs: ['M45.A04'],
      kind: 'transition', entity: 'reviewRequests', risk: 'external', idempotent: false,
      input: z.object({ id: z.string().describe('reviewRequests id') }),
      output: ENTITIES.reviewRequests.schema,
      handler: (i, ctx) => {
        const req = assertRef(ctx.store, 'reviewRequests', i.id);
        if (req.status === 'sent' || req.status === 'completed') throw new ActionError('CONFLICT', `Review request ${req.id} was already sent at ${req.sentAt}`);
        if (req.status !== 'draft') throw new ActionError('INVALID_TRANSITION', `Cannot send a ${req.status} review request`, { from: req.status, to: 'sent' });
        const c = assertRef(ctx.store, 'contacts', req.contactId);
        const prefs = c.communicationPreferences;
        if (req.channel === 'sms' && (!c.phone || prefs.smsOptOutAt)) throw new ActionError('GUARD_FAILED', `Contact ${c.id} cannot receive SMS (no phone or opted out)`);
        if (req.channel === 'email' && (!c.email || prefs.emailUnsubscribedAt)) throw new ActionError('GUARD_FAILED', `Contact ${c.id} cannot receive email (no address or unsubscribed)`);
        const to = req.channel === 'sms' ? c.phone : c.email;
        emitExternal(ctx, req.channel, { kind: 'review_request', reviewRequestId: req.id, contactId: c.id, to });
        return ctx.store.c('reviewRequests').update(req.id, { status: 'sent', sentAt: ctx.clock.now().toISOString() }).after!;
      },
    }),

    transitionAction({
      id: 'M45.A03', name: 'Cancel unsent review request',
      description: 'Cancel a review request that has not been sent yet (draft). Sent or completed requests cannot be cancelled.',
      synonyms: ['discard review request', 'drop draft review ask', 'withdraw review request'],
      overlapGroup: 'cancel',
      useWhen: 'Cancelling a review request that is still a draft.',
      entity: 'reviewRequests', to: 'cancelled', from: ['draft'], risk: 'destructive',
    }),

    searchAction({
      id: 'M45.A04', name: 'List review requests',
      description: 'List review requests by contact, status, channel or sent window.',
      synonyms: ['show review requests', 'which review asks were sent', 'pending review requests'],
      overlapGroup: 'search',
      useWhen: 'Looking at review requests (asks), not the reviews themselves. For received reviews use Search reviews.',
      entity: 'reviewRequests',
      textFields: ['id'],
      filters: {
        contactIds: inList('contactId', z.array(z.string())),
        status: eq('status', reqStatus),
        statuses: inList('status', z.array(reqStatus)),
        channel: eq('channel', channel),
        sentFrom: gte('sentAt', iso),
        sentTo: lte('sentAt', iso),
      },
      defaultSort: (a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id),
    }),

    createAction({
      id: 'M45.A05', name: 'Record simulated customer review',
      description: 'Record a (simulated) review left by a customer. If it answers a sent review request, the review is linked to that request and the request is marked completed; each request can be answered once.',
      synonyms: ['log a review', 'add customer review', 'simulate incoming review', 'capture review'],
      overlapGroup: 'create',
      useWhen: 'Logging a review received from a customer. Not for asking customers for reviews.',
      needs: ['M45.A04'],
      entity: 'reviews',
      input: z.object({
        contactId: z.string().optional(), requestId: z.string().optional().describe('reviewRequests id this review answers'),
        rating, comment: z.string().max(5000).default(''), source: source.default('direct'),
      }),
      refs: { contactId: 'contacts', requestId: 'reviewRequests' },
      validate: (i, ctx) => {
        if (!i.requestId) return;
        const req = assertRef(ctx.store, 'reviewRequests', i.requestId);
        if (req.status !== 'sent') throw new ActionError('GUARD_FAILED', `Review request ${req.id} is ${req.status}; only a sent request can receive a review`);
        if (i.contactId && i.contactId !== req.contactId) throw new ActionError('VALIDATION', `Request ${req.id} belongs to contact ${req.contactId}, not ${i.contactId}`);
        if (ctx.store.c('reviews').count((r) => r.requestId === req.id) > 0) throw new ActionError('CONFLICT', `Review request ${req.id} already has a review`);
      },
      build: (i, ctx) => {
        const req = i.requestId ? assertRef(ctx.store, 'reviewRequests', i.requestId) : null;
        if (req) ctx.store.c('reviewRequests').update(req.id, { status: 'completed' });
        return {
          contactId: req ? req.contactId : i.contactId ?? null, requestId: req ? req.id : null,
          rating: i.rating, comment: i.comment, source: i.source, responseText: null, responseStatus: 'none' as const, respondedAt: null,
        };
      },
    }),

    searchAction({
      id: 'M45.A06', name: 'Search reviews',
      description: 'Find received reviews by text, rating range, source, contact, response status or date window. "unanswered" = no published response.',
      synonyms: ['list reviews', 'bad reviews', 'reviews without a reply', 'five star reviews'],
      overlapGroup: 'search',
      useWhen: 'Looking for reviews customers left. For outbound review asks use List review requests.',
      entity: 'reviews',
      textFields: ['comment'],
      filters: {
        minRating: derived(rating, (r, v) => (r as { rating: number }).rating >= v),
        maxRating: derived(rating, (r, v) => (r as { rating: number }).rating <= v),
        source: eq('source', source),
        sources: inList('source', z.array(source)),
        contactId: eq('contactId', z.string()),
        responseStatus: eq('responseStatus', respStatus),
        unanswered: derived(z.boolean().describe('true: no published response yet'), (r, v) => ((r as { responseStatus: string }).responseStatus !== 'published') === v),
        createdFrom: gte('createdAt', iso),
        createdTo: lte('createdAt', iso),
      },
      defaultSort: (a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id),
    }),

    getAction({
      id: 'M45.A07', name: 'Get review details',
      description: 'Fetch one review by id with its rating, comment, source and response state.',
      synonyms: ['show review', 'open review', 'review info'],
      overlapGroup: 'get',
      useWhen: 'You have a review id.',
      entity: 'reviews',
    }),

    patchAction({
      id: 'M45.A08', name: 'Draft review response',
      description: 'Write (or rewrite) a reply to a review and save it as a draft. Nothing is public until Publish review response. A published response cannot be redrafted.',
      synonyms: ['write reply to review', 'prepare response to review', 'respond to review draft'],
      overlapGroup: 'draft',
      useWhen: 'Writing the reply text without posting it.',
      entity: 'reviews',
      input: z.object({ id: z.string().describe('reviews id'), text: z.string().min(1).max(4000) }),
      guard: (r) => { if (r.responseStatus === 'published') throw new ActionError('GUARD_FAILED', `Review ${r.id} already has a published response`); },
      apply: (_r, i) => ({ responseText: i.text, responseStatus: 'draft' as const }),
    }),

    customAction({
      id: 'M45.A09', name: 'Publish review response',
      description: 'Publish the drafted response to a review on its source (simulated). External: the reply becomes public. Requires a drafted response; publishing twice fails.',
      synonyms: ['post reply to review', 'send review response', 'reply publicly to review', 'go live with review reply'],
      overlapGroup: 'publish',
      useWhen: 'Making a drafted review response public.',
      needs: ['M45.A08'],
      kind: 'transition', entity: 'reviews', risk: 'external', idempotent: false,
      input: z.object({ id: z.string().describe('reviews id') }),
      output: ENTITIES.reviews.schema,
      handler: (i, ctx) => {
        const r = assertRef(ctx.store, 'reviews', i.id);
        if (r.responseStatus === 'published') throw new ActionError('CONFLICT', `Review ${r.id} response is already published`);
        if (r.responseStatus !== 'draft' || !r.responseText) throw new ActionError('GUARD_FAILED', `Review ${r.id} has no drafted response; draft one first`);
        emitExternal(ctx, 'publish', { kind: 'review_response', reviewId: r.id, source: r.source, text: r.responseText });
        return ctx.store.c('reviews').update(r.id, { responseStatus: 'published', respondedAt: ctx.clock.now().toISOString() }).after!;
      },
    }),

    customAction({
      id: 'M45.A10', name: 'Get review rating summary',
      description: 'Summarise ratings: review count, average rating (2 decimals), distribution per star 1-5, and how many are answered. Optional filters: source, date window.',
      synonyms: ['average rating', 'rating breakdown', 'how are our reviews', 'star distribution'],
      overlapGroup: 'get',
      useWhen: 'You want aggregate rating stats rather than individual reviews.',
      entity: 'reviews', risk: 'read',
      input: z.object({ source: source.optional(), from: iso.optional(), to: iso.optional() }),
      output: z.object({
        count: z.number(), average: z.number().nullable(),
        distribution: z.object({ '1': z.number(), '2': z.number(), '3': z.number(), '4': z.number(), '5': z.number() }),
        answered: z.number(),
      }),
      handler: (i, ctx) => {
        const from = i.from ? Date.parse(i.from) : -Infinity;
        const to = i.to ? Date.parse(i.to) : Infinity;
        const rows = ctx.store.c('reviews').find((r) => (!i.source || r.source === i.source) && Date.parse(r.createdAt) >= from && Date.parse(r.createdAt) <= to);
        const distribution = { '1': 0, '2': 0, '3': 0, '4': 0, '5': 0 };
        for (const r of rows) distribution[String(r.rating) as keyof typeof distribution] += 1;
        const sum = rows.reduce((s, r) => s + r.rating, 0);
        return {
          count: rows.length, average: rows.length === 0 ? null : Math.round((sum / rows.length) * 100) / 100,
          distribution, answered: rows.filter((r) => r.responseStatus === 'published').length,
        };
      },
    }),
  ],
});
