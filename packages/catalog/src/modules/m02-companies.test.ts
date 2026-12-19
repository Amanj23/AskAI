import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';
import mod from './m02-companies.ts';

let store: Store;
let ctx: HandlerContext<Store>;
beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any

describe('M02 Companies', () => {
  it('has the 10 catalog actions with exact names and D-12 risk tags', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Create company', 'Get company details', 'Search companies', 'Update company details', 'Archive company',
      'Link contact to company', 'Unlink contact from company', 'Assign account manager', 'Merge duplicate companies', 'List company contacts',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M02.A03': 'read', 'M02.A05': 'destructive', 'M02.A09': 'destructive', 'M02.A10': 'read', 'M02.A06': 'write' });
  });

  it('create refuses duplicate name or domain and inactive managers; normalises domain', async () => {
    const co = store.c('companies').all()[0]!;
    await expect(run('M02.A01', { name: co.name.toUpperCase() })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M02.A01', { name: 'Fresh Co', domain: `https://www.${co.domain}/about` })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M02.A01', { name: 'Fresh Co', accountManagerId: 'usr_0008' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const c = await run('M02.A01', { name: 'Fresh Co', domain: 'HTTPS://Fresh.example.test/x', address: { city: 'Pune' } });
    expect(c).toMatchObject({ domain: 'fresh.example.test', address: { city: 'Pune', line1: '' }, archived: false });
  });

  it('search filters by industry, city, size and manager', async () => {
    const co = store.c('companies').all()[0]!;
    const r = await run('M02.A03', { industry: co.industry.toUpperCase(), limit: 200 });
    expect(r.total).toBe(store.c('companies').count((c) => c.industry === co.industry && !c.archived));
    const big = await run('M02.A03', { minEmployees: 500, limit: 200 });
    expect(big.items.every((c: { employeeCount: number }) => c.employeeCount >= 500)).toBe(true);
    const byCity = await run('M02.A03', { city: co.address.city, limit: 200 });
    expect(byCity.items.map((c: { id: string }) => c.id)).toContain(co.id);
  });

  it('update merges the address and requires a field', async () => {
    const co = store.c('companies').all()[0]!;
    await expect(run('M02.A04', { id: co.id })).rejects.toMatchObject({ code: 'VALIDATION' });
    const u = await run('M02.A04', { id: co.id, address: { city: 'Mumbai' } });
    expect(u.address).toEqual({ ...co.address, city: 'Mumbai' });
  });

  it('link / unlink contact guards', async () => {
    const [c1, c2] = store.c('companies').all();
    const free = store.c('contacts').find((c) => c.companyId === null && !c.archived)[0]
      ?? store.c('contacts').update(store.c('contacts').find((c) => !c.archived)[0]!.id, { companyId: null }).after!;
    const linked = await run('M02.A06', { contactId: free.id, companyId: c1!.id });
    expect(linked.contact.companyId).toBe(c1!.id);
    await expect(run('M02.A06', { contactId: free.id, companyId: c1!.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M02.A06', { contactId: free.id, companyId: c2!.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const moved = await run('M02.A06', { contactId: free.id, companyId: c2!.id, replace: true });
    expect(moved).toMatchObject({ previousCompanyId: c1!.id, contact: { companyId: c2!.id } });
    await expect(run('M02.A07', { contactId: free.id, companyId: c1!.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(await run('M02.A07', { contactId: free.id, companyId: c2!.id })).toMatchObject({ companyId: null });
    await expect(run('M02.A07', { contactId: free.id })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('assign account manager needs an active user', async () => {
    const co = store.c('companies').all()[0]!;
    await expect(run('M02.A08', { id: co.id, accountManagerId: 'usr_0008' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(await run('M02.A08', { id: co.id, accountManagerId: 'usr_0004' })).toMatchObject({ accountManagerId: 'usr_0004' });
  });

  it('list company contacts returns linked non-archived contacts', async () => {
    const co = store.c('companies').find((c) => store.c('contacts').count((x) => x.companyId === c.id) > 1)[0]!;
    const r = await run('M02.A10', { companyId: co.id, limit: 200 });
    expect(r.total).toBe(store.c('contacts').count((x) => x.companyId === co.id && !x.archived));
    expect(r.items.every((c: { companyId: string }) => c.companyId === co.id)).toBe(true);
  });

  it('merge moves contacts, opportunities, notes, tags and invoices to the winner, then archives the loser', async () => {
    const [winner, loser] = store.c('companies').all();
    const contact = store.c('contacts').insert({ ...store.c('contacts').all()[0]!, id: undefined as never, companyId: loser!.id } as never);
    const opp = store.c('opportunities').insert({ name: 'o', contactId: contact.id, companyId: loser!.id, leadId: null, pipelineId: 'pip_0001', stageId: 'stg_sales_1', status: 'open', valueMinor: 1, currency: 'USD', ownerId: null, expectedCloseDate: null, lostReason: null, closedAt: null });
    const note = store.c('notes').insert({ body: 'n', authorId: null, attachedTo: { entity: 'companies', id: loser!.id }, pinned: false, revisions: [] });
    const tag = store.c('tags').all()[0]!;
    store.c('tagAssignments').insert({ tagId: tag.id, entity: 'companies', recordId: loser!.id });
    const invBefore = store.c('invoices').count((i) => i.companyId === loser!.id);

    const res = await run('M02.A09', { winnerId: winner!.id, loserId: loser!.id });

    expect(store.c('contacts').require(contact.id).companyId).toBe(winner!.id);
    expect(store.c('opportunities').require(opp.id).companyId).toBe(winner!.id);
    expect(store.c('notes').require(note.id).attachedTo).toEqual({ entity: 'companies', id: winner!.id });
    expect(store.c('tagAssignments').find((a) => a.entity === 'companies' && a.recordId === winner!.id && a.tagId === tag.id)).toHaveLength(1);
    expect(store.c('invoices').count((i) => i.companyId === loser!.id)).toBe(0);
    expect(res.moved.invoices ?? 0).toBe(invBefore);
    expect(store.c('contacts').count((c) => c.companyId === loser!.id)).toBe(0);
    expect(store.c('companies').require(loser!.id)).toMatchObject({ archived: true, mergedIntoId: winner!.id });
  });

  it('merge guards', async () => {
    const [a, b] = store.c('companies').all();
    await expect(run('M02.A09', { winnerId: a!.id, loserId: a!.id })).rejects.toMatchObject({ code: 'VALIDATION' });
    await run('M02.A09', { winnerId: a!.id, loserId: b!.id });
    await expect(run('M02.A09', { winnerId: a!.id, loserId: b!.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M02.A09', { winnerId: 'cmp_9999', loserId: a!.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
