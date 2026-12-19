import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';
import mod from './m12-sms.ts';
import { segmentSms } from './_shared-b.ts';

let store: Store;
let ctx: HandlerContext<Store>;
beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any

function newContact(over: { sms?: boolean; smsOptOutAt?: string | null; phone?: string | null } = {}) {
  return store.c('contacts').insert({
    firstName: 'Sam', lastName: 'Sms', email: 'sam@example.com', phone: over.phone === undefined ? '+1-555-0177' : over.phone, companyId: null, ownerId: null,
    source: 'test', timezone: 'UTC', city: 'X', relationships: [], mergedIntoId: null, archived: false,
    communicationPreferences: { sms: over.sms ?? true, email: true, phone: true, preferredChannel: null, smsOptOutAt: over.smsOptOutAt ?? null, emailUnsubscribedAt: null },
  });
}
const future = (hours: number): string => new Date(store.clock.now().getTime() + hours * 3_600_000).toISOString();

describe('SMS segmentation', () => {
  it('GSM-7: 160 for one message, 153 per part when concatenated', () => {
    expect(segmentSms('a'.repeat(160))).toMatchObject({ encoding: 'GSM-7', segments: 1, encodedLength: 160, remainingInSegment: 0 });
    expect(segmentSms('a'.repeat(161))).toMatchObject({ encoding: 'GSM-7', segments: 2, remainingInSegment: 2 * 153 - 161 });
    expect(segmentSms('a'.repeat(306)).segments).toBe(2);
    expect(segmentSms('a'.repeat(307)).segments).toBe(3);
  });
  it('GSM-7 extension characters count double', () => {
    expect(segmentSms('€'.repeat(80))).toMatchObject({ encoding: 'GSM-7', encodedLength: 160, segments: 1 });
    expect(segmentSms('€'.repeat(81))).toMatchObject({ encodedLength: 162, segments: 2 });
    expect(segmentSms('{}[]~^|\\').encodedLength).toBe(16);
  });
  it('UCS-2: 70 for one message, 67 per part; emoji count as two units', () => {
    expect(segmentSms('é'.repeat(70)).encoding).toBe('GSM-7'); // é is in the GSM basic set
    expect(segmentSms('ç'.repeat(70))).toMatchObject({ encoding: 'UCS-2', segments: 1, nonGsmCharacters: ['ç'] });
    expect(segmentSms('ç'.repeat(71)).segments).toBe(2);
    expect(segmentSms('ç'.repeat(134)).segments).toBe(2);
    expect(segmentSms('ç'.repeat(135)).segments).toBe(3);
    const emoji = segmentSms('hi 😀');
    expect(emoji).toMatchObject({ encoding: 'UCS-2', characters: 4, encodedLength: 5, segments: 1 });
    expect(segmentSms('😀'.repeat(36)).segments).toBe(2); // 72 units
  });
  it('one non-GSM character flips the whole message to UCS-2', () => {
    const s = segmentSms(`${'a'.repeat(100)}✓`);
    expect(s).toMatchObject({ encoding: 'UCS-2', segments: 2, nonGsmCharacters: ['✓'] });
  });
});

describe('M12 SMS', () => {
  it('has the 10 catalog actions with exact names and risks', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Draft SMS', 'Preview SMS segmentation', 'Send SMS', 'Schedule SMS', 'Cancel scheduled SMS', 'Get SMS details',
      'Search SMS messages', 'Get SMS delivery status', 'Receive simulated inbound SMS', 'Record SMS opt-out',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M12.A01': 'write', 'M12.A02': 'read', 'M12.A03': 'external', 'M12.A04': 'external', 'M12.A05': 'destructive', 'M12.A07': 'read', 'M12.A09': 'write', 'M12.A10': 'write' });
  });

  it('preview segmentation by body and by message id', async () => {
    expect(await run('M12.A02', { body: 'x'.repeat(161) })).toMatchObject({ encoding: 'GSM-7', segments: 2, perSegmentLimit: 153 });
    const msg = store.c('smsMessages').all()[0]!;
    expect(await run('M12.A02', { messageId: msg.id })).toMatchObject({ messageId: msg.id, body: msg.body });
    await expect(run('M12.A02', {})).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('draft never sends and ignores opt-out; sending the draft then respects it', async () => {
    const c = newContact({ smsOptOutAt: '2026-01-01T00:00:00.000Z', sms: false });
    const outbox = store.outbox.count();
    const draft = await run('M12.A01', { contactId: c.id, body: 'Hello there' });
    expect(draft).toMatchObject({ status: 'draft', sentAt: null, to: '+1-555-0177' });
    expect(store.outbox.count()).toBe(outbox);
    await expect(run('M12.A03', { messageId: draft.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(store.c('smsMessages').require(draft.id).status).toBe('draft');
    expect(store.outbox.count()).toBe(outbox);
  });

  it('draft needs a phone number', async () => {
    const c = newContact({ phone: null });
    await expect(run('M12.A01', { contactId: c.id, body: 'x' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('send: blocked for opted-out and sms-off contacts, nothing written', async () => {
    const before = store.hash();
    const optedOut = newContact({ smsOptOutAt: '2026-01-01T00:00:00.000Z' });
    const off = newContact({ sms: false });
    const afterInsert = store.hash();
    expect(afterInsert).not.toBe(before);
    await expect(run('M12.A03', { contactId: optedOut.id, body: 'Promo' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M12.A03', { contactId: off.id, body: 'Promo' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M12.A04', { contactId: optedOut.id, body: 'Promo', scheduledAt: future(5) })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(store.hash()).toBe(afterInsert);
  });

  it('send composes, records outbox, creates a thread and marks it read with lastOutboundAt', async () => {
    const c = newContact();
    const outbox = store.outbox.count();
    const m = await run('M12.A03', { contactId: c.id, body: 'Hi Sam' });
    expect(m).toMatchObject({ status: 'sent', direction: 'outbound', sentAt: store.clock.now().toISOString(), segments: 1 });
    expect(store.outbox.count()).toBe(outbox + 1);
    const conv = store.c('conversations').require(m.conversationId);
    expect(conv).toMatchObject({ contactId: c.id, channel: 'sms', unread: false, lastOutboundAt: store.clock.now().toISOString() });
    // a second message reuses the thread
    const m2 = await run('M12.A03', { contactId: c.id, body: 'Again' });
    expect(m2.conversationId).toBe(m.conversationId);
  });

  it('send an existing draft; sent messages cannot be re-sent', async () => {
    const c = newContact();
    const draft = await run('M12.A01', { contactId: c.id, body: 'Draft body' });
    const sent = await run('M12.A03', { messageId: draft.id });
    expect(sent).toMatchObject({ id: draft.id, status: 'sent' });
    await expect(run('M12.A03', { messageId: draft.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    await expect(run('M12.A03', { contactId: c.id })).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('idempotency key prevents a duplicate compose-send', async () => {
    const c = newContact();
    ctx = { ...ctx, idempotencyKey: 't1:s1:0' };
    const a = await run('M12.A03', { contactId: c.id, body: 'once' });
    const outbox = store.outbox.count();
    const b = await run('M12.A03', { contactId: c.id, body: 'once' });
    expect(b.id).toBe(a.id);
    expect(store.outbox.count()).toBe(outbox);
  });

  it('schedule requires the future; cancel works only while scheduled', async () => {
    const c = newContact();
    await expect(run('M12.A04', { contactId: c.id, body: 'later', scheduledAt: '2020-01-01T00:00:00.000Z' })).rejects.toMatchObject({ code: 'VALIDATION' });
    const s = await run('M12.A04', { contactId: c.id, body: 'later', scheduledAt: future(24) });
    expect(s).toMatchObject({ status: 'scheduled', scheduledAt: future(24) });
    expect(await run('M12.A05', { id: s.id })).toMatchObject({ status: 'cancelled' });
    await expect(run('M12.A05', { id: s.id })).rejects.toMatchObject({ code: 'CONFLICT' });

    const sent = await run('M12.A03', { contactId: c.id, body: 'now' });
    await expect(run('M12.A05', { id: sent.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    const draft = await run('M12.A01', { contactId: c.id, body: 'd' });
    await expect(run('M12.A05', { id: draft.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
  });

  it('scheduling a draft keeps its id; a scheduled message can be sent now', async () => {
    const c = newContact();
    const draft = await run('M12.A01', { contactId: c.id, body: 'd' });
    const sched = await run('M12.A04', { messageId: draft.id, scheduledAt: future(2) });
    expect(sched).toMatchObject({ id: draft.id, status: 'scheduled' });
    expect(await run('M12.A03', { messageId: draft.id })).toMatchObject({ status: 'sent', scheduledAt: null });
  });

  it('delivery status reflects stored state', async () => {
    const delivered = store.c('smsMessages').find((m) => m.status === 'delivered')[0]!;
    expect(await run('M12.A08', { id: delivered.id })).toMatchObject({ delivered: true, failed: false });
    const failed = store.c('smsMessages').find((m) => m.status === 'failed')[0]!;
    expect(await run('M12.A08', { id: failed.id })).toMatchObject({ failed: true, failureReason: failed.failureReason });
  });

  it('inbound simulation creates a received message and updates the conversation (unread, lastInboundAt, reopen)', async () => {
    const c = newContact();
    const first = await run('M12.A03', { contactId: c.id, body: 'out' });
    store.c('conversations').update(first.conversationId, { status: 'closed', unread: false });
    const r = await run('M12.A09', { contactId: c.id, body: 'Yes please' });
    expect(r.message).toMatchObject({ direction: 'inbound', status: 'received', conversationId: first.conversationId, from: '+1-555-0177' });
    expect(r.conversation).toMatchObject({ id: first.conversationId, unread: true, status: 'open', lastInboundAt: store.clock.now().toISOString() });
    // creates a thread when the contact has none
    const fresh = newContact();
    const r2 = await run('M12.A09', { contactId: fresh.id, body: 'hello' });
    expect(r2.conversation).toMatchObject({ contactId: fresh.id, channel: 'sms', unread: true });
  });

  it('opt-out records the preference, cancels scheduled texts, and blocks later sends', async () => {
    const c = newContact();
    const sched = await run('M12.A04', { contactId: c.id, body: 'later', scheduledAt: future(10) });
    const res = await run('M12.A10', { contactId: c.id });
    expect(res.cancelledScheduledSms).toBe(1);
    expect(res.contact.communicationPreferences).toMatchObject({ sms: false, smsOptOutAt: store.clock.now().toISOString() });
    expect(store.c('smsMessages').require(sched.id).status).toBe('cancelled');
    await expect(run('M12.A03', { contactId: c.id, body: 'x' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M12.A10', { contactId: c.id })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('search filters by status, direction and contact', async () => {
    const scheduled = await run('M12.A07', { statuses: ['scheduled'], limit: 200 });
    expect(scheduled.total).toBe(store.c('smsMessages').count((m) => m.status === 'scheduled'));
    const inbound = await run('M12.A07', { direction: 'inbound', limit: 200 });
    expect(inbound.total).toBe(store.c('smsMessages').count((m) => m.direction === 'inbound'));
  });
});
