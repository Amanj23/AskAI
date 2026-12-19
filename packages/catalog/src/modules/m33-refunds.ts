/**
 * M33 Refunds. Catalog: "Manage refund requests against recorded payments."
 * Status mapping: catalog "pending" = store status `requested`.
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import {
  defineModule, getAction, searchAction, createAction, patchAction, transitionAction, customAction, assertRef, emitExternal,
  eq, inList, gte, lte, derived,
} from '../factories/index.ts';
import { iso, refundBalance } from './_shared-d.ts';

const status = z.enum(['requested', 'approved', 'rejected', 'executed']);
const requirePending = (r: { id: string; status: string }): void => {
  if (r.status !== 'requested') throw new ActionError('GUARD_FAILED', `Refund ${r.id} is ${r.status}; only pending (requested) refunds can be changed`);
};

export default defineModule({
  id: 'M33',
  key: 'refunds',
  name: 'Refunds',
  description: 'Manage refund requests against recorded payments.',
  entity: 'refunds',
  stateMachine: { requested: ['approved', 'rejected'], approved: ['executed'], rejected: [], executed: [] },
  actions: [
    createAction({
      id: 'M33.A01', name: 'Create refund request',
      description: 'Open a pending refund request against a succeeded payment. Amount defaults to the full refundable balance (payment minus approved/executed refunds) and cannot exceed it.',
      synonyms: ['request a refund', 'customer wants money back', 'raise refund', 'open refund for payment'],
      overlapGroup: 'create', useWhen: 'Requesting money back on a recorded payment.', needs: ['M29.A03'],
      entity: 'refunds',
      input: z.object({ paymentId: z.string(), reason: z.string().min(1).max(500), amountMinor: z.number().int().positive().optional().describe('minor units; omit for the full refundable balance') }),
      refs: { paymentId: 'payments' },
      validate: (i, ctx) => {
        const p = ctx.store.c('payments').require(i.paymentId);
        if (p.status !== 'succeeded') throw new ActionError('GUARD_FAILED', `Payment ${p.id} is ${p.status}; only succeeded payments can be refunded`);
        const b = refundBalance(ctx, p.id);
        if (b.refundableMinor <= 0) throw new ActionError('GUARD_FAILED', `Payment ${p.id} has no refundable balance left`);
        if (i.amountMinor !== undefined && i.amountMinor > b.refundableMinor) throw new ActionError('GUARD_FAILED', `Amount ${i.amountMinor} exceeds refundable balance ${b.refundableMinor}`, { refundableMinor: b.refundableMinor });
      },
      build: (i, ctx) => {
        const p = ctx.store.c('payments').require(i.paymentId);
        return {
          paymentId: p.id, orderId: p.orderId, amountMinor: i.amountMinor ?? refundBalance(ctx, p.id).refundableMinor, currency: p.currency,
          reason: i.reason, status: 'requested' as const, executedAt: null,
        };
      },
    }),

    getAction({
      id: 'M33.A02', name: 'Get refund request',
      description: 'Fetch one refund request by id with amount, reason, status and execution time.',
      synonyms: ['show refund', 'refund details', 'look up refund'],
      overlapGroup: 'get', useWhen: 'The record is a refund.', needs: ['M33.A03'], entity: 'refunds',
    }),

    searchAction({
      id: 'M33.A03', name: 'Search refund requests',
      description: 'Find refunds by status, payment, order, amount range or request window. "Pending" means status requested.',
      synonyms: ['list refunds', 'pending refunds', 'refunds for payment', 'refunds awaiting approval'],
      overlapGroup: 'search', useWhen: 'Looking for refund requests.', entity: 'refunds',
      textFields: ['reason'],
      filters: {
        status: eq('status', status), statuses: inList('status', z.array(status)),
        paymentId: eq('paymentId', z.string()), orderId: eq('orderId', z.string()),
        minAmountMinor: gte('amountMinor', z.number().int()), maxAmountMinor: lte('amountMinor', z.number().int()),
        createdFrom: gte('createdAt', iso), createdTo: lte('createdAt', iso),
        pending: derived(z.boolean().describe('true = awaiting approval (status requested)'), (r, v) => (r.status === 'requested') === v),
      },
      defaultSort: (a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id),
    }),

    patchAction({
      id: 'M33.A04', name: 'Set refund reason',
      description: 'Change the reason on a pending refund request.',
      synonyms: ['edit refund reason', 'why the refund', 'update refund note'],
      entity: 'refunds',
      input: z.object({ id: z.string(), reason: z.string().min(1).max(500) }),
      guard: (r) => requirePending(r),
      apply: (_r, i) => ({ reason: i.reason }),
    }),

    patchAction({
      id: 'M33.A05', name: 'Set partial refund amount',
      description: 'Set the amount (minor units) of a pending refund request; cannot exceed the payment refundable balance.',
      synonyms: ['refund only part', 'reduce refund amount', 'partial refund of'],
      entity: 'refunds',
      input: z.object({ id: z.string(), amountMinor: z.number().int().positive() }),
      guard: (r, i, ctx) => {
        requirePending(r);
        const b = refundBalance(ctx, r.paymentId);
        if (i.amountMinor > b.refundableMinor) throw new ActionError('GUARD_FAILED', `Amount ${i.amountMinor} exceeds refundable balance ${b.refundableMinor}`, { refundableMinor: b.refundableMinor });
      },
      apply: (_r, i) => ({ amountMinor: i.amountMinor }),
    }),

    customAction({
      id: 'M33.A06', name: 'Check refundable balance', kind: 'custom', risk: 'read',
      description: 'For a payment, show how much can still be refunded: payment amount minus refunds already executed or approved. Pending and rejected requests do not reserve money.',
      synonyms: ['how much can be refunded', 'remaining refundable amount', 'refund headroom'],
      needs: ['M29.A03'], entity: 'refunds',
      input: z.object({ paymentId: z.string() }),
      output: z.object({ paymentId: z.string(), paymentAmountMinor: z.number(), executedMinor: z.number(), approvedMinor: z.number(), refundableMinor: z.number(), currency: z.string() }),
      handler: (i, ctx) => { assertRef(ctx.store, 'payments', i.paymentId); return refundBalance(ctx, i.paymentId); },
    }),

    transitionAction({
      id: 'M33.A07', name: 'Approve refund request',
      description: 'Approve a pending refund request. Re-checks the amount against the refundable balance at approval time.',
      synonyms: ['okay the refund', 'accept refund', 'sign off refund'],
      entity: 'refunds', to: 'approved', from: ['requested'],
      guard: (r, _i, ctx) => {
        const b = refundBalance(ctx, r.paymentId);
        if (r.amountMinor > b.refundableMinor) throw new ActionError('GUARD_FAILED', `Refund ${r.amountMinor} exceeds refundable balance ${b.refundableMinor}`, { refundableMinor: b.refundableMinor });
      },
    }),

    transitionAction({
      id: 'M33.A08', name: 'Reject refund request',
      description: 'Reject a pending refund request. The request is kept with status rejected.',
      synonyms: ['deny refund', 'decline refund', 'refuse money back'],
      entity: 'refunds', to: 'rejected', from: ['requested'],
      input: z.object({ id: z.string(), note: z.string().max(500).optional() }),
      extra: (r, i) => (i.note ? { reason: `${r.reason} | rejected: ${i.note}` } : {}),
    }),

    transitionAction({
      id: 'M33.A09', name: 'Execute simulated refund',
      description: 'Pay out an approved refund (simulated through the outbox, no real network). Marks the refund executed and, once the payment is fully refunded, marks the payment refunded.',
      synonyms: ['process refund', 'send the money back', 'issue refund', 'pay out refund'],
      entity: 'refunds', to: 'executed', from: ['approved'], risk: 'external',
      guard: (r, _i, ctx) => {
        const p = ctx.store.c('payments').require(r.paymentId);
        if (p.status !== 'succeeded') throw new ActionError('GUARD_FAILED', `Payment ${p.id} is ${p.status} and cannot be refunded`);
      },
      extra: (r, _i, ctx) => {
        emitExternal(ctx, 'payment', { type: 'refund', refundId: r.id, paymentId: r.paymentId, amountMinor: r.amountMinor, currency: r.currency });
        const now = ctx.clock.now().toISOString();
        const p = ctx.store.c('payments').require(r.paymentId);
        const executed = ctx.store.c('refunds').find((x) => x.paymentId === p.id && x.status === 'executed').reduce((s, x) => s + x.amountMinor, 0);
        if (executed + r.amountMinor >= p.amountMinor) ctx.store.c('payments').update(p.id, { status: 'refunded' });
        return { executedAt: now };
      },
    }),

    customAction({
      id: 'M33.A10', name: 'Get refund execution status', kind: 'custom', risk: 'read',
      description: 'Report whether a refund has been paid out: its status, execution time, the simulated outbox delivery, and whether the payment is now fully refunded.',
      synonyms: ['has the refund gone out', 'refund progress', 'did the refund go through'],
      needs: ['M33.A03'], entity: 'refunds',
      input: z.object({ id: z.string() }),
      output: z.object({
        id: z.string(), status, executed: z.boolean(), executedAt: z.string().nullable(), amountMinor: z.number(),
        outboxStatus: z.enum(['queued', 'delivered', 'failed']).nullable(), paymentStatus: z.string(), refundableMinor: z.number(),
      }),
      handler: (i, ctx) => {
        const r = assertRef(ctx.store, 'refunds', i.id);
        const p = ctx.store.c('payments').require(r.paymentId);
        const ob = ctx.store.outbox.find((o) => o.channel === 'payment' && o.payload.refundId === r.id)[0];
        return {
          id: r.id, status: r.status, executed: r.status === 'executed', executedAt: r.executedAt, amountMinor: r.amountMinor,
          outboxStatus: ob?.status ?? null, paymentStatus: p.status, refundableMinor: refundBalance(ctx, p.id).refundableMinor,
        };
      },
    }),
  ],
});
