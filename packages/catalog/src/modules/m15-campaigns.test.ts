import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';

import mod from './m15-campaigns.ts';

let store: Store;
let ctx: HandlerContext<Store>;
beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any
const future = (hours: number): string => new Date(store.clock.now().getTime() + hours * 3_600_000).toISOString();

function contact(over: { sms?: boolean; optOut?: string | null; email?: boolean; unsub?: string | null } = {}) {
  return store.c('contacts').insert({
    firstName: 'Cam', lastName: 'Paign', email: 'cam@example.com', phone: '+1-555-0133', companyId: null, ownerId: null, source: 'test', timezone: 'UTC', city: 'X',
    relationships: [], mergedIntoId: null, archived: false,
    communicationPreferences: { sms: over.sms ?? true, email: over.email ?? true, phone: true, preferredChannel: null, smsOptOutAt: over.optOut ?? null, emailUnsubscribedAt: over.unsub ?? null },
  });
}
const tplId = (channel: 'sms' | 'email'): string => store.c('messageTemplates').find((t) => t.channel === channel && !t.archived)[0]!.id;

describe('M15 Campaigns', () => {
  it('has the 10 catalog actions with exact names and risks', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Create campaign', 'Get campaign details', 'List campaigns', 'Set campaign audience', 'Add campaign message step',
      'Set campaign schedule', 'Launch campaign', 'Pause campaign', 'Resume campaign', 'Get campaign performance',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M15.A01': 'write', 'M15.A03': 'read', 'M15.A07': 'external', 'M15.A08': 'write', 'M15.A09': 'external', 'M15.A10': 'read' });
  });

  it('create starts as draft with an audience resolved from a contact smart list', async () => {
    const list = store.c('smartLists').find((s) => s.entity === 'contacts')[0]!;
    const c = await run('M15.A01', { name: 'Newsletter push', smartListId: list.id });
    expect(c).toMatchObject({ status: 'draft', smartListId: list.id, steps: [], launchedAt: null });
    expect(c.audienceContactIds.length).toBeGreaterThan(0);
    const lead = store.c('smartLists').find((s) => s.entity === 'leads')[0]!;
    await expect(run('M15.A01', { name: 'Bad', smartListId: lead.id })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M15.A01', { name: 'Past', scheduleAt: '2020-01-01T00:00:00.000Z' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M15.A01', { name: 'Ghost', audienceContactIds: ['con_9999'] })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('launch requires an audience and at least one step; nothing changes on failure', async () => {
    const empty = await run('M15.A01', { name: 'Empty' });
    await expect(run('M15.A07', { id: empty.id })).rejects.toMatchObject({ code: 'GUARD_FAILED', message: expect.stringContaining('audience') });
    const c1 = contact();
    await run('M15.A04', { id: empty.id, contactIds: [c1.id] });
    const before = store.hash();
    await expect(run('M15.A07', { id: empty.id })).rejects.toMatchObject({ code: 'GUARD_FAILED', message: expect.stringContaining('step') });
    expect(store.hash()).toBe(before);
    expect(store.c('campaigns').require(empty.id).status).toBe('draft');
  });

  it('step templates must match the channel and be active; steps only editable before launch', async () => {
    const c = await run('M15.A01', { name: 'Steps' });
    await expect(run('M15.A05', { id: c.id, channel: 'sms', templateId: tplId('email') })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const archived = store.c('messageTemplates').find((t) => t.archived)[0]!;
    await expect(run('M15.A05', { id: c.id, channel: archived.channel, templateId: archived.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const a = await run('M15.A05', { id: c.id, channel: 'email', templateId: tplId('email') });
    const b = await run('M15.A05', { id: c.id, channel: 'sms', templateId: tplId('sms'), delayHours: 24 });
    expect(b.steps.map((s: { id: string; delayHours: number }) => [s.id, s.delayHours])).toEqual([['stp_1', 0], ['stp_2', 24]]);
    expect(a.steps).toHaveLength(1);
    const running = store.c('campaigns').find((x) => x.status === 'running')[0];
    if (running) await expect(run('M15.A05', { id: running.id, channel: 'sms', templateId: tplId('sms') })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('schedule must be in the future; clearing a scheduled campaign returns it to draft', async () => {
    const c = await run('M15.A01', { name: 'Sched' });
    await expect(run('M15.A06', { id: c.id, scheduleAt: '2020-01-01T00:00:00.000Z' })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(await run('M15.A06', { id: c.id, scheduleAt: future(48) })).toMatchObject({ scheduleAt: future(48), status: 'draft' });
    expect(await run('M15.A06', { id: c.id, scheduleAt: null })).toMatchObject({ scheduleAt: null });
  });

  it('launch sends the first wave, skips opted-out contacts, counts stats and writes outbox', async () => {
    const ok = contact();
    const out = contact({ optOut: '2026-01-01T00:00:00.000Z', sms: false });
    const c = await run('M15.A01', { name: 'Go', audienceContactIds: [ok.id, out.id] });
    await run('M15.A05', { id: c.id, channel: 'sms', templateId: tplId('sms') });
    await run('M15.A05', { id: c.id, channel: 'email', templateId: tplId('email'), delayHours: 48 });
    const outbox = store.outbox.count();
    const res = await run('M15.A07', { id: c.id });
    expect(res).toMatchObject({ sent: 1, skippedOptedOut: 1, skippedNoAddress: 0 });
    expect(res.campaign).toMatchObject({ status: 'running', launchedAt: store.clock.now().toISOString(), stats: { sent: 1 } });
    expect(store.outbox.count()).toBe(outbox + 1);
    expect(store.c('smsMessages').count((m) => m.contactId === out.id && m.sentAt === store.clock.now().toISOString())).toBe(0);
    await expect(run('M15.A07', { id: c.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
  });

  it('launch with a future schedule only marks it scheduled and sends nothing', async () => {
    const ok = contact();
    const c = await run('M15.A01', { name: 'Later', audienceContactIds: [ok.id], scheduleAt: future(24) });
    await run('M15.A05', { id: c.id, channel: 'sms', templateId: tplId('sms') });
    const outbox = store.outbox.count();
    const res = await run('M15.A07', { id: c.id });
    expect(res.campaign.status).toBe('scheduled');
    expect(res.sent).toBe(0);
    expect(store.outbox.count()).toBe(outbox);
  });

  it('pause / resume follow the lifecycle', async () => {
    const running = store.c('campaigns').find((x) => x.status === 'running')[0]!;
    await expect(run('M15.A09', { id: running.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await run('M15.A08', { id: running.id })).toMatchObject({ status: 'paused' });
    await expect(run('M15.A08', { id: running.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await run('M15.A09', { id: running.id })).toMatchObject({ status: 'running' });
    const draft = store.c('campaigns').find((x) => x.status === 'draft')[0];
    if (draft) await expect(run('M15.A08', { id: draft.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
  });

  it('performance computes rates and tolerates zero denominators', async () => {
    const c = await run('M15.A01', { name: 'Perf' });
    expect(await run('M15.A10', { id: c.id })).toMatchObject({ sent: 0, deliveryRate: 0, openRate: 0, replyRate: 0, audienceSize: 0 });
    store.c('campaigns').update(c.id, { stats: { sent: 200, delivered: 100, opened: 25, replied: 5 } });
    expect(await run('M15.A10', { id: c.id })).toMatchObject({ deliveryRate: 0.5, openRate: 0.25, replyRate: 0.05 });
  });

  it('list filters by status', async () => {
    const r = await run('M15.A03', { statuses: ['running', 'paused'], limit: 200 });
    expect(r.total).toBe(store.c('campaigns').count((c) => c.status === 'running' || c.status === 'paused'));
  });
});
