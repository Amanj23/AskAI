import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';
import mod from './m03-leads.ts';

let store: Store;
let ctx: HandlerContext<Store>;
beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any

/** Independent definition of "replied" used to cross-check the handler. */
function repliedIds(store: Store): Set<string> {
  const out = new Set<string>();
  for (const l of store.c('leads').all()) {
    const created = Date.parse(l.createdAt);
    const inboundMsg = [...store.c('smsMessages').find((m) => m.contactId === l.contactId && m.direction === 'inbound'), ...store.c('emailMessages').find((m) => m.contactId === l.contactId && m.direction === 'inbound')]
      .some((m) => Date.parse(m.sentAt ?? m.createdAt) > created);
    const conv = store.c('conversations').find((c) => c.contactId === l.contactId).some((c) => c.lastInboundAt !== null && Date.parse(c.lastInboundAt) > created);
    if (inboundMsg || conv) out.add(l.id);
  }
  return out;
}

describe('M03 Leads', () => {
  it('has the 10 catalog actions with exact names and D-12 risk tags', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Create lead', 'Get lead details', 'Search leads', 'Update lead details', 'Assign lead owner',
      'Set lead source', 'Record qualification answers', 'Update lead score', 'Disqualify lead with reason', 'Convert lead to opportunity',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M03.A03': 'read', 'M03.A09': 'destructive', 'M03.A10': 'write', 'M03.A05': 'write' });
  });

  it('create: contact must be live, owner active, no second open lead for same contact+source', async () => {
    const ct = store.c('contacts').find((c) => !c.archived && store.c('leads').count((l) => l.contactId === c.id) === 0)[0]!;
    const l = await run('M03.A01', { contactId: ct.id, source: 'referral', score: 40 });
    expect(l).toMatchObject({ status: 'new', score: 40, ownerId: null, convertedOpportunityId: null });
    await expect(run('M03.A01', { contactId: ct.id, source: 'referral' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M03.A01', { contactId: ct.id, source: 'event', ownerId: 'usr_0008' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M03.A01', { contactId: 'con_9999', source: 'event' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const arch = store.c('contacts').find((c) => c.archived)[0]!;
    await expect(run('M03.A01', { contactId: arch.id, source: 'event' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('search: replied=true is exactly the leads whose contact messaged in after creation, with enrichment', async () => {
    const expected = repliedIds(store);
    const yes = await run('M03.A03', { replied: true, limit: 200 });
    expect(yes.items.map((x: { id: string }) => x.id).sort()).toEqual([...expected].sort());
    expect(yes.total).toBe(expected.size);
    expect(expected.size).toBeGreaterThan(0);
    for (const item of yes.items) {
      const ct = store.c('contacts').require(item.contactId);
      expect(item.contactName).toBe(`${ct.firstName} ${ct.lastName}`.trim());
      expect(item.contactEmail).toBe(ct.email);
      expect(Date.parse(item.lastInboundAt)).toBeGreaterThan(Date.parse(item.createdAt));
    }
    const no = await run('M03.A03', { replied: false, limit: 200 });
    expect(no.total).toBe(store.c('leads').count() - expected.size);
    expect(no.items.every((x: { id: string }) => !expected.has(x.id))).toBe(true);
    const all = await run('M03.A03', { limit: 200 });
    expect(all.total).toBe(150);
  });

  it('search: inbound BEFORE lead creation does not count; outbound never counts', async () => {
    const ct = store.c('contacts').find((c) => !c.archived && store.c('leads').count((l) => l.contactId === c.id) === 0 && store.c('smsMessages').count((m) => m.contactId === c.id) === 0)[0]!;
    const lead = store.c('leads').insert({ contactId: ct.id, source: 'organic', campaignId: null, status: 'new', score: 1, ownerId: null, qualificationAnswers: {}, disqualifiedReason: null, convertedOpportunityId: null, createdAt: '2026-12-10T10:00:00.000Z' });
    const sms = (direction: 'inbound' | 'outbound', at: string): void => {
      store.c('smsMessages').insert({ conversationId: null, contactId: ct.id, direction, status: direction === 'inbound' ? 'received' : 'sent', body: 'x', from: 'a', to: 'b', segments: 1, sentAt: at, scheduledAt: null, deliveredAt: null, failureReason: null, createdAt: at });
    };
    sms('inbound', '2026-12-09T10:00:00.000Z');
    sms('outbound', '2026-12-11T10:00:00.000Z');
    const find = async (replied: boolean): Promise<string[]> => (await run('M03.A03', { replied, query: ct.firstName, limit: 200 })).items.map((x: { id: string }) => x.id);
    expect(await find(true)).not.toContain(lead.id);
    expect(await find(false)).toContain(lead.id);
    const item = (await run('M03.A03', { query: ct.firstName, limit: 200 })).items.find((x: { id: string }) => x.id === lead.id);
    expect(item.lastInboundAt).toBe('2026-12-09T10:00:00.000Z');
    sms('inbound', '2026-12-12T10:00:00.000Z');
    expect(await find(true)).toContain(lead.id);
  });

  it('search: conversation lastInboundAt alone also counts as a reply', async () => {
    const ct = store.c('contacts').find((c) => !c.archived && store.c('leads').count((l) => l.contactId === c.id) === 0 && store.c('conversations').count((m) => m.contactId === c.id) === 0)[0]!;
    const lead = store.c('leads').insert({ contactId: ct.id, source: 'organic', campaignId: null, status: 'new', score: 1, ownerId: null, qualificationAnswers: {}, disqualifiedReason: null, convertedOpportunityId: null, createdAt: '2026-12-10T10:00:00.000Z' });
    store.c('conversations').insert({ contactId: ct.id, channel: 'chat', status: 'open', unread: true, ownerId: null, lastInboundAt: '2026-12-11T09:00:00.000Z', lastOutboundAt: null, comments: [] });
    const r = await run('M03.A03', { replied: true, query: ct.firstName, limit: 200 });
    expect(r.items.map((x: { id: string }) => x.id)).toContain(lead.id);
  });

  it('search: source/status/owner/score/date filters, limit and offset', async () => {
    const fb = await run('M03.A03', { sources: ['facebook_ads'], limit: 200 });
    expect(fb.total).toBe(store.c('leads').count((l) => l.source === 'facebook_ads'));
    const hi = await run('M03.A03', { minScore: 70, statuses: ['new', 'contacted'], limit: 200 });
    expect(hi.items.every((l: { score: number; status: string }) => l.score >= 70 && ['new', 'contacted'].includes(l.status))).toBe(true);
    const from = '2026-12-01T00:00:00.000Z';
    const recent = await run('M03.A03', { createdFrom: from, createdTo: '2026-12-31T00:00:00.000Z', limit: 200 });
    expect(recent.items.every((l: { createdAt: string }) => l.createdAt >= from)).toBe(true);
    const owner = store.c('leads').find((l) => l.ownerId !== null)[0]!.ownerId!;
    const mine = await run('M03.A03', { ownerIds: [owner], limit: 200 });
    expect(mine.items.every((l: { ownerId: string }) => l.ownerId === owner)).toBe(true);
    const p1 = await run('M03.A03', { limit: 5, offset: 0 });
    const p2 = await run('M03.A03', { limit: 5, offset: 5 });
    expect(p1.items).toHaveLength(5);
    expect(p2.items[0].id).not.toBe(p1.items[0].id);
    expect(p1.total).toBe(150);
    await expect(act('M03.A03').input.parseAsync({ limit: 201 })).rejects.toThrow();
  });

  it('assign owner: {leadId, ownerId}, owner must be active', async () => {
    const lead = store.c('leads').all()[0]!;
    await expect(run('M03.A05', { leadId: lead.id, ownerId: 'usr_0008' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M03.A05', { leadId: lead.id, ownerId: 'usr_0013' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M03.A05', { leadId: lead.id, ownerId: 'usr_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(run('M03.A05', { leadId: 'led_9999', ownerId: 'usr_0004' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const target = lead.ownerId === 'usr_0004' ? 'usr_0005' : 'usr_0004';
    expect(await run('M03.A05', { leadId: lead.id, ownerId: target })).toMatchObject({ id: lead.id, ownerId: target });
    await expect(run('M03.A05', { leadId: lead.id, ownerId: target })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('update details / source / answers / score respect closed leads and ranges', async () => {
    const open = store.c('leads').find((l) => l.status === 'new')[0]!;
    await expect(run('M03.A04', { id: open.id })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(await run('M03.A04', { id: open.id, status: 'contacted' })).toMatchObject({ status: 'contacted' });
    expect(await run('M03.A06', { id: open.id, source: 'partner' })).toMatchObject({ source: 'partner' });
    const a1 = await run('M03.A07', { id: open.id, answers: { budget: '5k' } });
    const a2 = await run('M03.A07', { id: open.id, answers: { timeline: 'Q1' } });
    expect(a2.qualificationAnswers).toEqual({ ...a1.qualificationAnswers, timeline: 'Q1' });
    await expect(run('M03.A07', { id: open.id, answers: {} })).rejects.toThrow();

    await expect(run('M03.A08', { id: open.id })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M03.A08', { id: open.id, score: 10, adjustBy: 1 })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(await run('M03.A08', { id: open.id, score: 80 })).toMatchObject({ score: 80 });
    expect(await run('M03.A08', { id: open.id, adjustBy: -30 })).toMatchObject({ score: 50 });
    await expect(run('M03.A08', { id: open.id, adjustBy: 60 })).rejects.toMatchObject({ code: 'VALIDATION' });

    const converted = store.c('leads').find((l) => l.status === 'converted')[0]!;
    await expect(run('M03.A06', { id: converted.id, source: 'organic' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M03.A08', { id: converted.id, score: 5 })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('disqualify records the reason; converted and already-disqualified leads are refused', async () => {
    const open = store.c('leads').find((l) => l.status === 'contacted')[0]!;
    await expect(run('M03.A09', { id: open.id, reason: 'no' })).rejects.toThrow();
    const d = await run('M03.A09', { id: open.id, reason: 'Out of budget' });
    expect(d).toMatchObject({ status: 'disqualified', disqualifiedReason: 'Out of budget' });
    await expect(run('M03.A09', { id: open.id, reason: 'Out of budget' })).rejects.toMatchObject({ code: 'CONFLICT' });
    const converted = store.c('leads').find((l) => l.status === 'converted')[0]!;
    await expect(run('M03.A09', { id: converted.id, reason: 'Changed mind' })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
  });

  it('convert creates a linked open opportunity and marks the lead converted', async () => {
    const lead = store.c('leads').find((l) => l.status === 'qualified')[0]!;
    const before = store.c('opportunities').count();
    const r = await run('M03.A10', { leadId: lead.id, valueMinor: 250000, currency: 'inr' });
    expect(store.c('opportunities').count()).toBe(before + 1);
    expect(r.lead).toMatchObject({ status: 'converted', convertedOpportunityId: r.opportunity.id });
    expect(r.opportunity).toMatchObject({ leadId: lead.id, contactId: lead.contactId, status: 'open', valueMinor: 250000, currency: 'INR', pipelineId: 'pip_0001', stageId: 'stg_sales_1', ownerId: lead.ownerId });
    await expect(run('M03.A10', { leadId: lead.id })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('convert guards: disqualified lead, stage outside pipeline, archived pipeline; failures write nothing', async () => {
    const dq = store.c('leads').find((l) => l.status === 'disqualified')[0]!;
    const open = store.c('leads').find((l) => l.status === 'new')[0]!;
    const audit = store.audit.length;
    await expect(run('M03.A10', { leadId: dq.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    await expect(run('M03.A10', { leadId: open.id, pipelineId: 'pip_0001', stageId: 'stg_partn_1' })).rejects.toMatchObject({ code: 'VALIDATION' });
    store.c('pipelines').update('pip_0002', { archived: true });
    const audit2 = store.audit.length;
    await expect(run('M03.A10', { leadId: open.id, pipelineId: 'pip_0002' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(store.audit.length).toBe(audit2);
    expect(audit2).toBeGreaterThan(audit);
  });

  it('convert is idempotent for the same idempotency key', async () => {
    const lead = store.c('leads').find((l) => l.status === 'new')[0]!;
    ctx = { ...ctx, idempotencyKey: 't1:s1:0' };
    const a = await run('M03.A10', { leadId: lead.id });
    const b = await run('M03.A10', { leadId: lead.id });
    expect(b.opportunity.id).toBe(a.opportunity.id);
    expect(store.c('opportunities').count((o) => o.leadId === lead.id)).toBe(1);
  });

  it('converts into a stage named by name (D-59)', async () => {
    const lead = store.c('leads').find((l) => l.status === 'contacted')[0]!;
    const r = await run('M03.A10', { leadId: lead.id, pipelineId: 'pip_0001', stageId: 'Proposal', valueMinor: 215000 });
    expect(r.opportunity).toMatchObject({ pipelineId: 'pip_0001', stageId: 'stg_sales_4', valueMinor: 215000 });
  });
});
