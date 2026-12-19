import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';

import mod from './m17-event-triggers.ts';
import wfMod from './m16-workflows.ts';

let store: Store;
let ctx: HandlerContext<Store>;
beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any

const publishedWorkflow = async (name: string): Promise<{ id: string }> => {
  const tpl = store.c('messageTemplates').find((t) => t.channel === 'email' && !t.archived)[0]!.id;
  const w = await wfMod.actions.find((a) => a.id === 'M16.A01')!.handler({ name, steps: [{ type: 'send_email', templateId: tpl }] }, ctx);
  return wfMod.actions.find((a) => a.id === 'M16.A08')!.handler({ id: w.id }, ctx);
};

describe('M17 Event Triggers', () => {
  it('has the 10 catalog actions with exact names and risks', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Create event trigger', 'Get trigger configuration', 'List event triggers', 'Set trigger event type', 'Update trigger conditions',
      'Bind trigger to workflow', 'Enable trigger', 'Disable trigger', 'Test trigger with sample event', 'Get trigger firing history',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M17.A01': 'write', 'M17.A03': 'read', 'M17.A06': 'write', 'M17.A07': 'external', 'M17.A08': 'write', 'M17.A09': 'write', 'M17.A10': 'read' });
  });

  it('M17.A01 creates the trigger DISABLED, with the contract event types and conditions', async () => {
    const t = await run('M17.A01', { name: 'On submit', eventType: 'form.submitted', conditions: [{ field: 'formId', op: 'eq', value: 'frm_0001' }] });
    expect(t).toMatchObject({ enabled: false, eventType: 'form.submitted', workflowId: null, conditions: [{ field: 'formId', op: 'eq', value: 'frm_0001' }] });
    for (const e of ['lead.created', 'form.submitted', 'appointment.booked', 'invoice.overdue', 'contact.tag_added', 'payment.failed']) {
      expect(act('M17.A01').input.safeParse({ name: 'x', eventType: e }).success).toBe(true);
    }
    expect(act('M17.A01').input.safeParse({ name: 'x', eventType: 'something.else' }).success).toBe(false);
    expect((await run('M17.A01', { name: 'No conds', eventType: 'lead.created' })).conditions).toEqual([]);
  });

  it('create with a workflow validates it exists and is not already bound', async () => {
    await expect(run('M17.A01', { name: 'x', eventType: 'lead.created', workflowId: 'wfl_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const bound = store.c('workflows').find((w) => w.triggerId !== null)[0]!;
    await expect(run('M17.A01', { name: 'x', eventType: 'lead.created', workflowId: bound.id })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('bind updates both sides and moves a previous binding', async () => {
    const w1 = await publishedWorkflow('W1');
    const w2 = await publishedWorkflow('W2');
    const t = await run('M17.A01', { name: 'T', eventType: 'lead.created' });
    await run('M17.A06', { id: t.id, workflowId: w1.id });
    expect(store.c('workflows').require(w1.id).triggerId).toBe(t.id);
    await expect(run('M17.A06', { id: t.id, workflowId: w1.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    await run('M17.A06', { id: t.id, workflowId: w2.id });
    expect(store.c('workflows').require(w1.id).triggerId).toBeNull();
    expect(store.c('workflows').require(w2.id).triggerId).toBe(t.id);
    const t2 = await run('M17.A01', { name: 'T2', eventType: 'lead.created' });
    await expect(run('M17.A06', { id: t2.id, workflowId: w2.id })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('enable needs a bound, published workflow; disable and double-toggle behave', async () => {
    const t = await run('M17.A01', { name: 'T', eventType: 'lead.created' });
    await expect(run('M17.A07', { id: t.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const draftWf = await wfMod.actions.find((a) => a.id === 'M16.A01')!.handler({ name: 'Draft WF', steps: [] }, ctx);
    await run('M17.A06', { id: t.id, workflowId: draftWf.id });
    await expect(run('M17.A07', { id: t.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(store.c('eventTriggers').require(t.id).enabled).toBe(false);
    const pub = await publishedWorkflow('Pub');
    const t2 = await run('M17.A01', { name: 'T2', eventType: 'invoice.overdue', workflowId: pub.id });
    expect(await run('M17.A07', { id: t2.id })).toMatchObject({ enabled: true });
    await expect(run('M17.A07', { id: t2.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await run('M17.A08', { id: t2.id })).toMatchObject({ enabled: false });
    await expect(run('M17.A08', { id: t2.id })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('set event type and update conditions', async () => {
    const t = await run('M17.A01', { name: 'T', eventType: 'lead.created' });
    await expect(run('M17.A04', { id: t.id, eventType: 'lead.created' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await run('M17.A04', { id: t.id, eventType: 'payment.failed' })).toMatchObject({ eventType: 'payment.failed' });
    expect(await run('M17.A05', { id: t.id, conditions: [{ field: 'amountMinor', op: 'gte', value: 1000 }] })).toMatchObject({ conditions: [{ field: 'amountMinor' }] });
    expect(await run('M17.A05', { id: t.id, conditions: [] })).toMatchObject({ conditions: [] });
  });

  it('test trigger evaluates conditions, logs a test firing and never starts a run', async () => {
    const t = await run('M17.A01', { name: 'T', eventType: 'form.submitted', conditions: [{ field: 'formId', op: 'eq', value: 'frm_0001' }, { field: 'source', op: 'in', value: ['web', 'ad'] }] });
    const runs = store.c('workflowRuns').count();
    const hit = await run('M17.A09', { id: t.id, sampleEvent: { formId: 'frm_0001', source: 'web' } });
    expect(hit).toMatchObject({ matched: true, failedConditions: [] });
    expect(hit.firing).toMatchObject({ test: true, matched: true, runId: null, triggerId: t.id });
    const miss = await run('M17.A09', { id: t.id, sampleEvent: { formId: 'frm_0002', source: 'web' } });
    expect(miss.matched).toBe(false);
    expect(miss.failedConditions).toHaveLength(1);
    expect(store.c('workflowRuns').count()).toBe(runs);
    expect(store.c('triggerFirings').count((f) => f.triggerId === t.id)).toBe(2);
    const none = await run('M17.A01', { name: 'Any', eventType: 'lead.created' });
    expect((await run('M17.A09', { id: none.id })).matched).toBe(true);
  });

  it('firing history filters by trigger, matched and test flags, newest first', async () => {
    const trg = store.c('triggerFirings').all()[0]!.triggerId;
    const h = await run('M17.A10', { triggerId: trg, limit: 200 });
    expect(h.total).toBe(store.c('triggerFirings').count((f) => f.triggerId === trg));
    const times = h.items.map((f: { firedAt: string }) => f.firedAt);
    expect([...times].sort().reverse()).toEqual(times);
    const tests = await run('M17.A10', { test: true, limit: 200 });
    expect(tests.total).toBe(store.c('triggerFirings').count((f) => f.test));
    const unmatched = await run('M17.A10', { matched: false, limit: 200 });
    expect(unmatched.items.every((f: { matched: boolean }) => !f.matched)).toBe(true);
  });
});
