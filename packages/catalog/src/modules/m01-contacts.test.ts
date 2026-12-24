import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';
import mod from './m01-contacts.ts';

let store: Store;
let ctx: HandlerContext<Store>;
beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any

const NAMES = [
  'Create contact', 'Get contact details', 'Search contacts', 'Update contact details', 'Archive contact',
  'Merge duplicate contacts', 'Assign contact owner', 'Set communication preferences', 'Add contact relationship', 'View contact activity timeline',
];

describe('M01 Contacts', () => {
  it('has the 10 catalog actions with exact names and D-12 risk tags', () => {
    expect(mod.actions.map((a) => a.name)).toEqual(NAMES);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M01.A01': 'write', 'M01.A02': 'read', 'M01.A03': 'read', 'M01.A05': 'destructive', 'M01.A06': 'destructive', 'M01.A10': 'read' });
  });

  it('create refuses duplicate email (case-insensitive) and deactivated owners; defaults timezone from clock', async () => {
    const existing = store.c('contacts').find((c) => !c.archived && !!c.email)[0]!;
    await expect(run('M01.A01', { firstName: 'Dup', email: existing.email!.toUpperCase() })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M01.A01', { firstName: 'X', ownerId: 'usr_0008' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M01.A01', { firstName: 'X', companyId: 'cmp_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const c = await run('M01.A01', { firstName: 'Zed', email: 'zed@example.test' });
    expect(c).toMatchObject({ firstName: 'Zed', lastName: '', archived: false, timezone: store.clock.timeZone, source: 'manual' });
  });

  it('create and update refuse an email without "@"', () => {
    const email = 'owen.castellanos.northwind.com';
    expect(act('M01.A01').input.safeParse({ firstName: 'Owen', email }).success).toBe(false);
    expect(act('M01.A04').input.safeParse({ id: 'con_0001', email }).success).toBe(false);
  });

  it('search: query, ownerId, companyId, cities and tagIds filters', async () => {
    const c = store.c('contacts').all()[0]!;
    const byName = await run('M01.A03', { query: `${c.firstName} ${c.lastName}` });
    expect(byName.items.map((x: { id: string }) => x.id)).toContain(c.id);
    const byEmail = await run('M01.A03', { query: c.email!.toUpperCase() });
    expect(byEmail.items[0].id).toBe(c.id);
    const byOwner = await run('M01.A03', { ownerId: c.ownerId, limit: 200 });
    expect(byOwner.total).toBe(store.c('contacts').count((x) => x.ownerId === c.ownerId && !x.archived));
    const byCompany = await run('M01.A03', { companyId: c.companyId, limit: 200 });
    expect(byCompany.items.every((x: { companyId: string }) => x.companyId === c.companyId)).toBe(true);
    const byCity = await run('M01.A03', { cities: [c.city.toUpperCase()], limit: 200 });
    expect(byCity.items.every((x: { city: string }) => x.city === c.city)).toBe(true);
    expect(byCity.items.map((x: { id: string }) => x.id)).toContain(c.id);

    const a = store.c('tagAssignments').find((x) => x.entity === 'contacts')[0]!;
    const byTag = await run('M01.A03', { tagIds: [a.tagId], limit: 200 });
    const expected = store.c('tagAssignments').find((x) => x.entity === 'contacts' && x.tagId === a.tagId).map((x) => x.recordId).filter((id) => !store.c('contacts').require(id).archived);
    expect(byTag.items.map((x: { id: string }) => x.id).sort()).toEqual([...new Set(expected)].sort());
  });

  it('update requires a field and blocks someone else\'s email', async () => {
    const [a, b] = store.c('contacts').find((c) => !c.archived && !!c.email);
    await expect(run('M01.A04', { id: a!.id })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M01.A04', { id: a!.id, email: b!.email })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await run('M01.A04', { id: a!.id, city: 'Pune', email: a!.email })).toMatchObject({ city: 'Pune' });
  });

  it('assign owner needs an active user', async () => {
    const c = store.c('contacts').all()[0]!;
    await expect(run('M01.A07', { id: c.id, ownerId: 'usr_0008' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M01.A07', { id: c.id, ownerId: 'usr_0013' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(await run('M01.A07', { id: c.id, ownerId: 'usr_0004' })).toMatchObject({ ownerId: 'usr_0004' });
  });

  it('communication preferences: opt-out timestamps and preferred-channel guard', async () => {
    const c = store.c('contacts').find((x) => x.communicationPreferences.sms && !x.archived)[0]!;
    await expect(run('M01.A08', { id: c.id })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M01.A08', { id: c.id, sms: false, preferredChannel: 'sms' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const off = await run('M01.A08', { id: c.id, sms: false });
    expect(off.communicationPreferences).toMatchObject({ sms: false, smsOptOutAt: store.clock.now().toISOString() });
    expect(off.communicationPreferences.preferredChannel).not.toBe('sms');
    const on = await run('M01.A08', { id: c.id, sms: true });
    expect(on.communicationPreferences.smsOptOutAt).toBeNull();
  });

  it('add relationship: no self-link, no duplicates', async () => {
    const [a, b] = store.c('contacts').find((c) => !c.archived && c.relationships.length === 0);
    await expect(run('M01.A09', { id: a!.id, relatedContactId: a!.id, type: 'spouse' })).rejects.toMatchObject({ code: 'VALIDATION' });
    const r = await run('M01.A09', { id: a!.id, relatedContactId: b!.id, type: 'Spouse' });
    expect(r.relationships).toEqual([{ contactId: b!.id, type: 'spouse' }]);
    await expect(run('M01.A09', { id: a!.id, relatedContactId: b!.id, type: 'spouse' })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('merge moves tags, notes, tasks, opportunities, messages and field values to the winner, then archives the loser', async () => {
    const [winner, loser] = store.c('contacts').find((c) => !c.archived);
    const tagA = store.c('tags').all()[0]!;
    const tagB = store.c('tags').all()[1]!;
    // loser has tagA+tagB, winner already has tagA (duplicate must be dropped, not doubled)
    for (const [rec, tag] of [[winner!, tagA], [loser!, tagA], [loser!, tagB]] as const) {
      if (!store.c('tagAssignments').find((a) => a.recordId === rec.id && a.tagId === tag.id).length) {
        store.c('tagAssignments').insert({ tagId: tag.id, entity: 'contacts', recordId: rec.id });
      }
    }
    const note = store.c('notes').insert({ body: 'n', authorId: null, attachedTo: { entity: 'contacts', id: loser!.id }, pinned: false, revisions: [] });
    const task = store.c('tasks').insert({ title: 't', description: '', contactId: loser!.id, relatedEntity: { entity: 'contacts', id: loser!.id }, ownerId: null, dueAt: null, priority: 'low', status: 'open', completedAt: null });
    const opp = store.c('opportunities').insert({ name: 'o', contactId: loser!.id, companyId: null, leadId: null, pipelineId: 'pip_0001', stageId: 'stg_sales_1', status: 'open', valueMinor: 1, currency: 'USD', ownerId: null, expectedCloseDate: null, lostReason: null, closedAt: null });
    const third = store.c('contacts').find((c) => !c.archived && c.id !== winner!.id && c.id !== loser!.id)[0]!;
    store.c('contacts').update(third.id, { relationships: [{ contactId: loser!.id, type: 'colleague' }] });

    const res = await run('M01.A06', { winnerId: winner!.id, loserId: loser!.id });

    expect(store.c('notes').require(note.id).attachedTo).toEqual({ entity: 'contacts', id: winner!.id });
    expect(store.c('tasks').require(task.id)).toMatchObject({ contactId: winner!.id, relatedEntity: { entity: 'contacts', id: winner!.id } });
    expect(store.c('opportunities').require(opp.id).contactId).toBe(winner!.id);
    expect(store.c('contacts').require(third.id).relationships).toEqual([{ contactId: winner!.id, type: 'colleague' }]);
    const winnerTags = store.c('tagAssignments').find((a) => a.recordId === winner!.id).map((a) => a.tagId);
    expect(winnerTags.filter((t) => t === tagA.id)).toHaveLength(1);
    expect(winnerTags).toContain(tagB.id);
    expect(store.c('tagAssignments').find((a) => a.recordId === loser!.id)).toHaveLength(0);
    expect(store.c('contacts').require(loser!.id)).toMatchObject({ archived: true, mergedIntoId: winner!.id });
    expect(res.moved.notes).toBeGreaterThanOrEqual(1);
    expect(res.moved.tasks).toBeGreaterThanOrEqual(1);
    expect(res.moved.opportunities).toBeGreaterThanOrEqual(1);
    // nothing anywhere still points at the loser
    expect(store.c('tasks').find((x) => x.contactId === loser!.id)).toHaveLength(0);
    expect(store.c('notes').find((x) => x.attachedTo?.id === loser!.id)).toHaveLength(0);
    expect(store.c('opportunities').find((x) => x.contactId === loser!.id)).toHaveLength(0);
    expect(store.c('smsMessages').find((x) => x.contactId === loser!.id)).toHaveLength(0);
    expect(res.dropped.tagAssignments).toBeGreaterThanOrEqual(1);
    // merged contacts no longer appear in search
    const found = await run('M01.A03', { limit: 200 });
    expect(found.items.map((x: { id: string }) => x.id)).not.toContain(loser!.id);
  });

  it('merge guards: self, archived loser, archived winner, missing id; failed merge leaves store unchanged', async () => {
    const [a, b] = store.c('contacts').find((c) => !c.archived);
    await expect(run('M01.A06', { winnerId: a!.id, loserId: a!.id })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M01.A06', { winnerId: a!.id, loserId: 'con_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const arch = store.c('contacts').find((c) => c.archived)[0]!;
    const before = store.audit.length;
    await expect(run('M01.A06', { winnerId: a!.id, loserId: arch.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M01.A06', { winnerId: arch.id, loserId: b!.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(store.audit.length).toBe(before);
  });

  it('activity timeline merges linked records newest first and honours limit/entities', async () => {
    const tl0 = store.c('tasks').all().find((t) => t.contactId)!;
    const t = await run('M01.A10', { id: tl0.contactId, limit: 200 });
    expect(t.total).toBeGreaterThan(0);
    const times = t.items.map((x: { at: string }) => Date.parse(x.at));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    expect(t.items.some((x: { entity: string; id: string }) => x.entity === 'tasks' && x.id === tl0.id)).toBe(true);
    const only = await run('M01.A10', { id: tl0.contactId, entities: ['tasks'] });
    expect(only.items.every((x: { entity: string }) => x.entity === 'tasks')).toBe(true);
    expect((await run('M01.A10', { id: tl0.contactId, limit: 1 })).items).toHaveLength(1);
    await expect(run('M01.A10', { id: 'con_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
