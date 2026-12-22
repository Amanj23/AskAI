/**
 * M15 Campaigns. Catalog: "Coordinate audience-based outreach campaigns."
 * Lifecycle: draft -> (scheduled) -> running <-> paused -> completed. Launch needs an audience and at least one step.
 * Launching simulates only the first wave (steps with delayHours 0) and skips contacts who opted out of that channel;
 * later steps are not simulated (there is no scheduler).
 */
import { z } from 'zod';
import { ENTITIES } from '@askai/store';
import type { EntityTypes } from '@askai/store';
import { ActionError, matchAll } from '@askai/core';
import {
  defineModule, getAction, searchAction, createAction, transitionAction, customAction, assertRef, emitExternal, eq, inList, contains,
} from '../factories/index.ts';
import {
  assertFuture, contactVariables, emailBlockReason, iso, renderText, segmentSms, smsBlockReason, upd, BIZ_EMAIL, BIZ_PHONE, type Ctx,
} from './_shared-b.ts';

const status = z.enum(['draft', 'scheduled', 'running', 'paused', 'completed']);
type Campaign = EntityTypes['campaigns'];

const campaignOut = ENTITIES.campaigns.schema;

/** Audience from a smart list: its rules evaluated over non-archived contacts (symbolic dates resolve now). */
function audienceFromSmartList(ctx: Ctx, smartListId: string): string[] {
  const sl = assertRef(ctx.store, 'smartLists', smartListId);
  if (sl.entity !== 'contacts') {
    throw new ActionError('VALIDATION', `Smart list ${sl.id} is over ${sl.entity}; campaign audiences must be a contact list`, { entity: sl.entity });
  }
  return ctx.store.c('contacts').find((c) => !c.archived && c.mergedIntoId === null && matchAll(c, sl.filters, ctx.clock)).map((c) => c.id);
}

function assertEditable(c: Campaign): void {
  if (c.status !== 'draft' && c.status !== 'scheduled') {
    throw new ActionError('GUARD_FAILED', `Campaign ${c.id} is ${c.status}; audience, steps and schedule can only be changed while draft or scheduled`);
  }
}

export default defineModule({
  id: 'M15',
  key: 'campaigns',
  name: 'Campaigns',
  description: 'Coordinate audience-based outreach campaigns.',
  entity: 'campaigns',
  stateMachine: { draft: ['scheduled', 'running'], scheduled: ['running'], running: ['paused', 'completed'], paused: ['running', 'completed'] },
  actions: [
    createAction({
      id: 'M15.A01', name: 'Create campaign',
      description: 'Create a draft outreach campaign. Optionally give an audience (a contact smart list, or explicit contact ids) and a future schedule time. Add message steps next; nothing is sent until Launch campaign.',
      synonyms: ['new campaign', 'start an outreach campaign', 'set up a drip campaign', 'build a blast'],
      overlapGroup: 'create',
      useWhen: 'Setting up a campaign. For a one-off message to one contact use Send SMS / Send email.',
      needs: ['M09.A03'],
      entity: 'campaigns',
      input: z.object({
        name: z.string().min(1).max(160),
        smartListId: z.string().optional().describe('contact smart list to use as the audience'),
        audienceContactIds: z.array(z.string()).max(5000).optional().describe('explicit contacts; ignored if smartListId is given'),
        scheduleAt: iso.optional().describe('future start time'),
      }),
      refs: { smartListId: 'smartLists', audienceContactIds: 'contacts' },
      validate: (i, ctx) => {
        if (i.smartListId) audienceFromSmartList(ctx, i.smartListId);
        if (i.scheduleAt) assertFuture(ctx, i.scheduleAt, 'scheduleAt');
      },
      build: (i, ctx) => ({
        name: i.name, status: 'draft' as const, smartListId: i.smartListId ?? null,
        audienceContactIds: i.smartListId ? audienceFromSmartList(ctx, i.smartListId) : [...new Set(i.audienceContactIds ?? [])],
        steps: [], scheduleAt: i.scheduleAt ?? null, launchedAt: null, stats: { sent: 0, delivered: 0, opened: 0, replied: 0 },
      }),
    }),

    getAction({
      id: 'M15.A02', name: 'Get campaign details',
      description: 'Fetch one campaign by id: status, audience size/ids, steps, schedule, launch time and stats.',
      synonyms: ['show campaign', 'open campaign', 'campaign info'],
      overlapGroup: 'get',
      useWhen: 'You have a campaign id. For rates and delivery numbers use Get campaign performance.',
      entity: 'campaigns',
    }),

    searchAction({
      id: 'M15.A03', name: 'List campaigns',
      description: 'List campaigns, filtered by name text, status, or smart list.',
      synonyms: ['show campaigns', 'find campaigns', 'running campaigns', 'which campaigns are paused'],
      overlapGroup: 'search',
      useWhen: 'Browsing or looking up campaigns.',
      entity: 'campaigns',
      textFields: ['name'],
      filters: {
        status: eq('status', status),
        statuses: inList('status', z.array(status)),
        smartListId: eq('smartListId', z.string()),
        name: contains('name', z.string()),
      },
      defaultSort: (a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id),
    }),

    customAction({
      id: 'M15.A04', name: 'Set campaign audience',
      description: 'Set who a draft or scheduled campaign targets: either a contact smart list (evaluated now into a contact-id snapshot) or an explicit list of contact ids. Replaces the previous audience.',
      synonyms: ['choose campaign recipients', 'target a list', 'change who gets the campaign', 'define campaign contacts'],
      needs: ['M15.A03', 'M09.A03'],
      entity: 'campaigns',
      risk: 'write',
      input: z.object({
        id: z.string(),
        smartListId: z.string().optional().describe('contact smart list'),
        contactIds: z.array(z.string()).max(5000).optional().describe('explicit contacts (used when no smartListId)'),
      }),
      output: campaignOut,
      handler: (i, ctx) => {
        const c = assertRef(ctx.store, 'campaigns', i.id);
        assertEditable(c);
        if (!i.smartListId && !i.contactIds) throw new ActionError('VALIDATION', 'Provide smartListId or contactIds');
        let ids: string[];
        if (i.smartListId) ids = audienceFromSmartList(ctx, i.smartListId);
        else {
          ids = [...new Set(i.contactIds)];
          for (const id of ids) assertRef(ctx.store, 'contacts', id);
        }
        return upd(ctx, 'campaigns', c.id, { smartListId: i.smartListId ?? null, audienceContactIds: ids });
      },
    }),

    customAction({
      id: 'M15.A05', name: 'Add campaign message step',
      description: 'Append an SMS or email step to a draft or scheduled campaign, using an active template of the same channel. delayHours is the wait after the previous step (0 = at launch).',
      synonyms: ['add a message to the campaign', 'add follow-up step', 'append email step', 'add text step to campaign'],
      needs: ['M15.A03', 'M14.A03'],
      entity: 'campaigns',
      risk: 'write',
      input: z.object({
        id: z.string(), channel: z.enum(['sms', 'email']), templateId: z.string().describe('messageTemplates id'),
        delayHours: z.number().int().min(0).max(24 * 90).default(0),
      }),
      output: campaignOut,
      handler: (i, ctx) => {
        const c = assertRef(ctx.store, 'campaigns', i.id);
        assertEditable(c);
        const t = assertRef(ctx.store, 'messageTemplates', i.templateId);
        if (t.archived) throw new ActionError('GUARD_FAILED', `Template ${t.id} is archived`);
        if (t.channel !== i.channel) throw new ActionError('GUARD_FAILED', `Template ${t.id} is an ${t.channel} template but the step is ${i.channel}`);
        const n = c.steps.reduce((m, s) => Math.max(m, Number(/(\d+)$/.exec(s.id)?.[1] ?? 0)), 0) + 1;
        return upd(ctx, 'campaigns', c.id, { steps: [...c.steps, { id: `stp_${n}`, channel: i.channel, templateId: t.id, delayHours: i.delayHours }] });
      },
    }),

    customAction({
      id: 'M15.A06', name: 'Set campaign schedule',
      description: 'Set (or clear with null) when a draft or scheduled campaign should start. A set time must be in the future. Launch campaign then queues it for that time instead of starting immediately.',
      synonyms: ['schedule the campaign', 'pick a start time', 'when should the campaign start', 'reschedule campaign'],
      needs: ['M15.A03'],
      entity: 'campaigns',
      risk: 'write',
      input: z.object({ id: z.string(), scheduleAt: iso.nullable() }),
      output: campaignOut,
      handler: (i, ctx) => {
        const c = assertRef(ctx.store, 'campaigns', i.id);
        assertEditable(c);
        if (i.scheduleAt) assertFuture(ctx, i.scheduleAt, 'scheduleAt');
        // A scheduled campaign whose time is cleared goes back to draft.
        return upd(ctx, 'campaigns', c.id, { scheduleAt: i.scheduleAt, status: i.scheduleAt === null && c.status === 'scheduled' ? 'draft' : c.status });
      },
    }),

    customAction({
      id: 'M15.A07', name: 'Launch campaign',
      description: 'Launch a draft or scheduled campaign. Requires a non-empty audience and at least one step. With a future schedule time it becomes scheduled; otherwise it starts running and the first wave (steps with delay 0) is sent to audience members who have not opted out of that channel. Returns how many were sent and skipped.',
      synonyms: ['start the campaign', 'send the campaign', 'go live with campaign', 'kick off campaign'],
      overlapGroup: 'send',
      useWhen: 'Starting a whole campaign to its audience. For one contact use Send SMS / Send email; to continue a paused campaign use Resume campaign.',
      needs: ['M15.A03'],
      entity: 'campaigns',
      risk: 'external',
      input: z.object({ id: z.string() }),
      output: z.object({ campaign: campaignOut, sent: z.number(), skippedOptedOut: z.number(), skippedNoAddress: z.number() }),
      handler: (i, ctx) => {
        const c = assertRef(ctx.store, 'campaigns', i.id);
        if (c.status !== 'draft' && c.status !== 'scheduled') {
          throw new ActionError('INVALID_TRANSITION', `Cannot launch campaign ${c.id} from ${c.status}${c.status === 'paused' ? ' (use Resume campaign)' : ''}`, { from: c.status, to: 'running' });
        }
        if (c.audienceContactIds.length === 0) throw new ActionError('GUARD_FAILED', `Campaign ${c.id} has no audience; set one first`);
        if (c.steps.length === 0) throw new ActionError('GUARD_FAILED', `Campaign ${c.id} has no message steps; add at least one first`);
        for (const s of c.steps) {
          const t = s.templateId ? ctx.store.c('messageTemplates').get(s.templateId) : undefined;
          if (!t || t.archived) throw new ActionError('GUARD_FAILED', `Step ${s.id} uses a missing or archived template`, { stepId: s.id });
        }
        const now = ctx.clock.now();
        if (c.scheduleAt && Date.parse(c.scheduleAt) > now.getTime()) {
          const campaign = upd(ctx, 'campaigns', c.id, { status: 'scheduled' });
          return { campaign, sent: 0, skippedOptedOut: 0, skippedNoAddress: 0 };
        }
        const stamp = now.toISOString();
        let sent = 0;
        let skippedOptedOut = 0;
        let skippedNoAddress = 0;
        for (const step of c.steps.filter((s) => s.delayHours === 0)) {
          const tpl = ctx.store.c('messageTemplates').require(step.templateId!);
          for (const cid of c.audienceContactIds) {
            const contact = ctx.store.c('contacts').get(cid);
            if (!contact) continue;
            const reason = step.channel === 'sms' ? smsBlockReason(contact) : emailBlockReason(contact);
            if (reason) {
              if (/no (phone|email)/.test(reason)) skippedNoAddress += 1; else skippedOptedOut += 1;
              continue;
            }
            const vars = contactVariables(contact);
            const body = renderText(tpl.body, vars).text;
            if (step.channel === 'sms') {
              const m = ctx.store.c('smsMessages').insert({
                conversationId: null, contactId: contact.id, direction: 'outbound', status: 'sent', body, from: BIZ_PHONE, to: contact.phone ?? '',
                segments: Math.max(1, segmentSms(body).segments), sentAt: stamp, scheduledAt: null, deliveredAt: null, failureReason: null,
              });
              emitExternal(ctx, 'sms', { messageId: m.id, to: m.to, campaignId: c.id });
            } else {
              const m = ctx.store.c('emailMessages').insert({
                conversationId: null, contactId: contact.id, direction: 'outbound', status: 'sent', purpose: 'marketing',
                relatedEntity: { entity: 'campaigns', id: c.id }, subject: renderText(tpl.subject ?? c.name, vars).text, body, from: BIZ_EMAIL,
                to: contact.email ?? '', sentAt: stamp, scheduledAt: null, deliveredAt: null, failureReason: null,
              });
              emitExternal(ctx, 'email', { messageId: m.id, to: m.to, campaignId: c.id });
            }
            sent += 1;
          }
        }
        const campaign = upd(ctx, 'campaigns', c.id, { status: 'running', launchedAt: stamp, stats: { ...c.stats, sent: c.stats.sent + sent } });
        return { campaign, sent, skippedOptedOut, skippedNoAddress };
      },
    }),

    transitionAction({
      id: 'M15.A08', name: 'Pause campaign',
      description: 'Pause a running campaign so no further steps go out. It can be resumed later.',
      synonyms: ['hold the campaign', 'stop campaign temporarily', 'freeze outreach'],
      overlapGroup: 'status',
      useWhen: 'Temporarily stopping a campaign (not workflows: use Pause workflow).',
      needs: ['M15.A03'],
      entity: 'campaigns', to: 'paused', from: ['running'],
    }),

    transitionAction({
      id: 'M15.A09', name: 'Resume campaign',
      description: 'Resume a paused campaign so its remaining steps continue.',
      synonyms: ['unpause campaign', 'restart paused campaign', 'continue the campaign'],
      overlapGroup: 'status',
      useWhen: 'Continuing a paused campaign (a draft campaign needs Launch campaign instead).',
      needs: ['M15.A03'],
      entity: 'campaigns', to: 'running', from: ['paused'], risk: 'external',
    }),

    customAction({
      id: 'M15.A10', name: 'Get campaign performance',
      description: 'Report a campaign\'s results: audience size, steps, sent/delivered/opened/replied counts and the rates delivered/sent, opened/delivered and replied/delivered (0 when the denominator is 0).',
      synonyms: ['how did the campaign do', 'campaign stats', 'open rate of campaign', 'campaign results'],
      needs: ['M15.A03'],
      entity: 'campaigns',
      risk: 'read',
      input: z.object({ id: z.string() }),
      output: z.object({
        campaignId: z.string(), status, audienceSize: z.number(), stepCount: z.number(), launchedAt: z.string().nullable(),
        sent: z.number(), delivered: z.number(), opened: z.number(), replied: z.number(),
        deliveryRate: z.number(), openRate: z.number(), replyRate: z.number(),
      }),
      handler: (i, ctx) => {
        const c = assertRef(ctx.store, 'campaigns', i.id);
        const r = (n: number, d: number): number => (d === 0 ? 0 : Math.round((n / d) * 10000) / 10000);
        return {
          campaignId: c.id, status: c.status, audienceSize: c.audienceContactIds.length, stepCount: c.steps.length, launchedAt: c.launchedAt,
          ...c.stats, deliveryRate: r(c.stats.delivered, c.stats.sent), openRate: r(c.stats.opened, c.stats.delivered),
          replyRate: r(c.stats.replied, c.stats.delivered),
        };
      },
    }),
  ],
});
