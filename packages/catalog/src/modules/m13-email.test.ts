import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';
import mod from './m13-email.ts';

let store: Store;
let ctx: HandlerContext<Store>;
beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any

function newContact(over: { email?: boolean; unsub?: string | null; address?: string | null } = {}) {
  return store.c('contacts').insert({
    firstName: 'Eve', lastName: 'Mail', email: over.address === undefined ? 'eve@example.com' : over.address, phone: '+1-555-0166', companyId: null, ownerId: null,
    source: 'test', timezone: 'UTC', city: 'X', relationships: [], mergedIntoId: null, archived: false,
    communicationPreferences: { sms: true, email: over.email ?? true, phone: true, preferredChannel: null, smsOptOutAt: null, emailUnsubscribedAt: over.unsub ?? null },
  });
}
const future = (hours: number): string => new Date(store.clock.now().getTime() + hours * 3_600_000).toISOString();

describe('M13 Email', () => {
  it('has the 10 catalog actions with exact names and risks', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Draft email', 'Preview email', 'Send email', 'Schedule email', 'Cancel scheduled email', 'Get email details',
      'Search email messages', 'Get email delivery status', 'Receive simulated inbound email', 'Record email unsubscribe',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M13.A01': 'write', 'M13.A02': 'read', 'M13.A03': 'external', 'M13.A04': 'external', 'M13.A05': 'destructive', 'M13.A07': 'read', 'M13.A09': 'write', 'M13.A10': 'write' });
  });

  it('M13.A01 draft creates status draft, never sends, and works even when unsubscribed', async () => {
    const c = newContact({ unsub: '2026-01-01T00:00:00.000Z', email: false });
    const outbox = store.outbox.count();
    const inv = store.c('invoices').all()[0]!;
    const d = await run('M13.A01', {
      contactId: c.id, subject: 'Hello', body: 'Body', purpose: 'follow_up', relatedEntity: { entity: 'invoices', id: inv.id },
    });
    expect(d).toMatchObject({ status: 'draft', direction: 'outbound', purpose: 'follow_up', relatedEntity: { entity: 'invoices', id: inv.id }, sentAt: null, to: 'eve@example.com' });
    expect(store.outbox.count()).toBe(outbox);
    expect((await run('M13.A01', { contactId: c.id, subject: 's', body: 'b' })).purpose).toBe('general');
  });

  it('draft validates template, related entity and address', async () => {
    const c = newContact();
    const sms = store.c('messageTemplates').find((t) => t.channel === 'sms' && !t.archived)[0]!;
    const email = store.c('messageTemplates').find((t) => t.channel === 'email' && !t.archived)[0]!;
    const archived = store.c('messageTemplates').find((t) => t.archived)[0]!;
    await expect(run('M13.A01', { contactId: c.id, subject: 's', body: 'b', templateId: sms.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    if (archived.channel === 'email') await expect(run('M13.A01', { contactId: c.id, subject: 's', body: 'b', templateId: archived.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M13.A01', { contactId: c.id, subject: 's', body: 'b', templateId: 'tpl_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await run('M13.A01', { contactId: c.id, subject: 's', body: 'b', templateId: email.id })).status).toBe('draft');
    await expect(run('M13.A01', { contactId: c.id, subject: 's', body: 'b', relatedEntity: { entity: 'invoices', id: 'inv_9999' } })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(run('M13.A01', { contactId: c.id, subject: 's', body: 'b', relatedEntity: { entity: 'nope', id: 'x' } })).rejects.toMatchObject({ code: 'VALIDATION' });
    const noAddr = newContact({ address: null });
    await expect(run('M13.A01', { contactId: noAddr.id, subject: 's', body: 'b' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('send/schedule are blocked for unsubscribed and email-off contacts and write nothing', async () => {
    const unsub = newContact({ unsub: '2026-02-02T00:00:00.000Z' });
    const off = newContact({ email: false });
    const draft = await run('M13.A01', { contactId: unsub.id, subject: 's', body: 'b' });
    const snapshot = store.hash();
    await expect(run('M13.A03', { messageId: draft.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M13.A03', { contactId: off.id, subject: 's', body: 'b' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M13.A04', { messageId: draft.id, scheduledAt: future(3) })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(store.hash()).toBe(snapshot);
  });

  it('send marks sent, writes outbox and threads general email', async () => {
    const c = newContact();
    const outbox = store.outbox.count();
    const m = await run('M13.A03', { contactId: c.id, subject: 'Hi', body: 'Body' });
    expect(m).toMatchObject({ status: 'sent', sentAt: store.clock.now().toISOString(), from: 'hello@acme-demo.test' });
    expect(store.outbox.count()).toBe(outbox + 1);
    expect(store.c('conversations').require(m.conversationId)).toMatchObject({ channel: 'email', contactId: c.id, unread: false });
    // marketing mail does not create threads
    const mk = await run('M13.A03', { contactId: c.id, subject: 'Promo', body: 'Body', purpose: 'marketing' });
    expect(mk.conversationId).toBeNull();
  });

  it('schedule requires the future and cancel only works while scheduled', async () => {
    const c = newContact();
    await expect(run('M13.A04', { contactId: c.id, subject: 's', body: 'b', scheduledAt: '2020-01-01T00:00:00.000Z' })).rejects.toMatchObject({ code: 'VALIDATION' });
    const s = await run('M13.A04', { contactId: c.id, subject: 's', body: 'b', scheduledAt: future(48) });
    expect(s.status).toBe('scheduled');
    expect(await run('M13.A05', { id: s.id })).toMatchObject({ status: 'cancelled' });
    const sent = await run('M13.A03', { contactId: c.id, subject: 's', body: 'b' });
    await expect(run('M13.A05', { id: sent.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    const draft = await run('M13.A01', { contactId: c.id, subject: 's', body: 'b' });
    await expect(run('M13.A05', { id: draft.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
  });

  it('M13.A07 search honours the contract filters', async () => {
    const inv = store.c('emailMessages').find((m) => m.relatedEntity?.entity === 'invoices')[0]!;
    const byRel = await run('M13.A07', { relatedEntityIds: [inv.relatedEntity!.id], limit: 200 });
    expect(byRel.items.map((m: { id: string }) => m.id)).toContain(inv.id);
    const purposeSent = await run('M13.A07', { purpose: 'invoice_reminder', statuses: ['sent', 'delivered'], direction: 'outbound', limit: 200 });
    expect(purposeSent.total).toBe(store.c('emailMessages').count((m) => m.purpose === 'invoice_reminder' && (m.status === 'sent' || m.status === 'delivered') && m.direction === 'outbound'));
    const byContact = await run('M13.A07', { contactIds: [inv.contactId], limit: 200 });
    expect(byContact.items.every((m: { contactId: string }) => m.contactId === inv.contactId)).toBe(true);
    const from = '2026-12-01T00:00:00.000Z';
    const windowed = await run('M13.A07', { sentFrom: from, limit: 200 });
    expect(windowed.items.every((m: { sentAt: string }) => m.sentAt >= from)).toBe(true);
    const to = await run('M13.A07', { sentTo: from, limit: 200 });
    expect(to.items.every((m: { sentAt: string }) => m.sentAt <= from)).toBe(true);
  });

  it('preview flags unresolved variables and consent blockers', async () => {
    const ok = newContact();
    const p = await run('M13.A02', { contactId: ok.id, subject: 'Hi {{name}}', body: 'Dear {{name}}, see {{link}}' });
    expect(p).toMatchObject({ canSend: true, blockedReason: null, unresolvedVariables: ['name', 'link'], to: 'eve@example.com' });
    const bad = newContact({ unsub: '2026-01-01T00:00:00.000Z' });
    expect(await run('M13.A02', { contactId: bad.id, subject: 's', body: 'b' })).toMatchObject({ canSend: false });
    await expect(run('M13.A02', {})).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('delivery status reports bounced', async () => {
    const bounced = store.c('emailMessages').find((m) => m.status === 'bounced')[0];
    if (bounced) expect(await run('M13.A08', { id: bounced.id })).toMatchObject({ bounced: true, failureReason: bounced.failureReason });
    const delivered = store.c('emailMessages').find((m) => m.status === 'delivered' && m.direction === 'outbound')[0]!;
    expect(await run('M13.A08', { id: delivered.id })).toMatchObject({ delivered: true });
  });

  it('inbound simulation updates the conversation and respects inReplyTo', async () => {
    const c = newContact();
    const out = await run('M13.A03', { contactId: c.id, subject: 'Q', body: 'Question?' });
    store.c('conversations').update(out.conversationId, { status: 'closed' });
    const r = await run('M13.A09', { contactId: c.id, subject: 'Re: Q', body: 'Answer', inReplyToId: out.id });
    expect(r.message).toMatchObject({ direction: 'inbound', status: 'delivered', conversationId: out.conversationId });
    expect(r.conversation).toMatchObject({ unread: true, status: 'open', lastInboundAt: store.clock.now().toISOString() });
    const other = newContact();
    await expect(run('M13.A09', { contactId: other.id, subject: 's', body: 'b', inReplyToId: out.id })).rejects.toMatchObject({ code: 'VALIDATION' });
    const fresh = await run('M13.A09', { contactId: other.id, subject: 's', body: 'b' });
    expect(fresh.conversation).toMatchObject({ contactId: other.id, channel: 'email', unread: true });
  });

  it('unsubscribe records the preference, cancels scheduled email, blocks later sends', async () => {
    const c = newContact();
    const s = await run('M13.A04', { contactId: c.id, subject: 's', body: 'b', scheduledAt: future(5) });
    const res = await run('M13.A10', { contactId: c.id });
    expect(res.cancelledScheduledEmails).toBe(1);
    expect(res.contact.communicationPreferences).toMatchObject({ email: false, emailUnsubscribedAt: store.clock.now().toISOString() });
    expect(store.c('emailMessages').require(s.id).status).toBe('cancelled');
    await expect(run('M13.A03', { contactId: c.id, subject: 's', body: 'b' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M13.A10', { contactId: c.id })).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});
