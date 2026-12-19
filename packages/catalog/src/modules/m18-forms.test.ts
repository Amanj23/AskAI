import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';

import mod from './m18-forms.ts';

let store: Store;
let ctx: HandlerContext<Store>;
beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any

const basicFields = [
  { label: 'Name', type: 'text', required: true },
  { label: 'Email', type: 'email', required: true },
  { label: 'Plan', type: 'dropdown', options: ['Basic', 'Pro'] },
];

describe('M18 Forms', () => {
  it('has the 10 catalog actions with exact names and risks', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Create form', 'Get form definition', 'List forms', 'Add form field', 'Update form field', 'Reorder form fields',
      'Set form validation rules', 'Publish form', 'Submit simulated form response', 'List form submissions',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M18.A01': 'write', 'M18.A03': 'read', 'M18.A04': 'write', 'M18.A08': 'external', 'M18.A09': 'write', 'M18.A10': 'read' });
  });

  it('create assigns ordered field ids and validates dropdown options and duplicate labels', async () => {
    const f = await run('M18.A01', { name: 'Lead form', fields: basicFields });
    expect(f).toMatchObject({ status: 'draft' });
    expect(f.fields.map((x: { id: string; order: number; label: string }) => [x.id, x.order, x.label])).toEqual([['fld_1', 0, 'Name'], ['fld_2', 1, 'Email'], ['fld_3', 2, 'Plan']]);
    await expect(run('M18.A01', { name: 'x', fields: [{ label: 'Pick', type: 'dropdown' }] })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M18.A01', { name: 'x', fields: [{ label: 'A', type: 'text', options: ['x'] }] })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M18.A01', { name: 'x', fields: [{ label: 'A', type: 'text' }, { label: 'a', type: 'text' }] })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('add / update / reorder fields', async () => {
    const f = await run('M18.A01', { name: 'Edit', fields: basicFields });
    const added = await run('M18.A04', { id: f.id, field: { label: 'Phone', type: 'phone' }, position: 0 });
    expect(added.fields.map((x: { label: string; order: number }) => [x.label, x.order])).toEqual([['Phone', 0], ['Name', 1], ['Email', 2], ['Plan', 3]]);
    expect(new Set(added.fields.map((x: { id: string }) => x.id)).size).toBe(4);
    await expect(run('M18.A04', { id: f.id, field: { label: 'phone', type: 'text' } })).rejects.toMatchObject({ code: 'CONFLICT' });
    const upd = await run('M18.A05', { id: f.id, fieldId: 'fld_3', required: true, options: ['Basic', 'Pro', 'Team'] });
    expect(upd.fields.find((x: { id: string }) => x.id === 'fld_3')).toMatchObject({ required: true, options: ['Basic', 'Pro', 'Team'] });
    await expect(run('M18.A05', { id: f.id, fieldId: 'fld_3', type: 'text', options: ['x'] })).rejects.toMatchObject({ code: 'VALIDATION' });
    const asText = await run('M18.A05', { id: f.id, fieldId: 'fld_3', type: 'text' }); // leaving dropdown clears its options
    expect(asText.fields.find((x: { id: string }) => x.id === 'fld_3')).toMatchObject({ type: 'text', options: [] });
    await expect(run('M18.A05', { id: f.id, fieldId: 'fld_3', type: 'dropdown' })).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('reorder requires a full permutation of field ids', async () => {
    const f = await run('M18.A01', { name: 'Order', fields: basicFields });
    const r = await run('M18.A06', { id: f.id, fieldIds: ['fld_3', 'fld_1', 'fld_2'] });
    expect(r.fields.map((x: { id: string; order: number }) => [x.id, x.order])).toEqual([['fld_3', 0], ['fld_1', 1], ['fld_2', 2]]);
    await expect(run('M18.A06', { id: f.id, fieldIds: ['fld_1', 'fld_2'] })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M18.A06', { id: f.id, fieldIds: ['fld_1', 'fld_1', 'fld_2'] })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M18.A06', { id: f.id, fieldIds: ['fld_1', 'fld_2', 'fld_9'] })).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('validation rules: bounds, regex validity and field type', async () => {
    const f = await run('M18.A01', { name: 'Rules', fields: basicFields });
    const ok = await run('M18.A07', { id: f.id, fieldId: 'fld_1', minLength: 2, maxLength: 20, pattern: '^[A-Za-z ]+$' });
    expect(ok.fields[0].validation).toEqual({ minLength: 2, maxLength: 20, pattern: '^[A-Za-z ]+$' });
    await expect(run('M18.A07', { id: f.id, fieldId: 'fld_1', minLength: 10, maxLength: 5 })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M18.A07', { id: f.id, fieldId: 'fld_1', pattern: '([' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M18.A07', { id: f.id, fieldId: 'fld_3', maxLength: 5 })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M18.A07', { id: f.id, fieldId: 'fld_9', maxLength: 5 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const cleared = await run('M18.A07', { id: f.id, fieldId: 'fld_1' });
    expect(cleared.fields[0].validation).toEqual({ minLength: null, maxLength: null, pattern: null });
  });

  it('publish needs at least one field and cannot repeat', async () => {
    const empty = await run('M18.A01', { name: 'Empty' });
    await expect(run('M18.A08', { id: empty.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const f = await run('M18.A01', { name: 'Full', fields: basicFields });
    expect(await run('M18.A08', { id: f.id })).toMatchObject({ status: 'published' });
    await expect(run('M18.A08', { id: f.id })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('submission: only published forms; reports every validation problem; links contact by email', async () => {
    const f = await run('M18.A01', { name: 'Sub', fields: basicFields });
    await expect(run('M18.A09', { id: f.id, data: { Name: 'A', Email: 'a@b.co' } })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await run('M18.A07', { id: f.id, fieldId: 'fld_1', minLength: 3 });
    await run('M18.A08', { id: f.id });
    const err = await run('M18.A09', { id: f.id, data: { Name: 'A', Email: 'nope', Plan: 'Gold', Extra: 'x' } }).catch((e: { code: string; details: { errors: string[] } }) => e);
    expect(err.code).toBe('VALIDATION');
    expect(err.details.errors).toHaveLength(4);
    await expect(run('M18.A09', { id: f.id, data: { Email: 'a@b.co' } })).rejects.toMatchObject({ code: 'VALIDATION' }); // Name required
    const existing = store.c('contacts').find((c) => !!c.email && !c.archived)[0]!;
    const before = store.c('formSubmissions').count();
    const sub = await run('M18.A09', { id: f.id, data: { Name: 'Alice', Email: existing.email!.toUpperCase(), Plan: 'Pro' } });
    expect(sub).toMatchObject({ formId: f.id, contactId: store.c('contacts').find((c) => c.email?.toLowerCase() === existing.email!.toLowerCase())[0]!.id, submittedAt: store.clock.now().toISOString() });
    expect(store.c('formSubmissions').count()).toBe(before + 1);
    const anon = await run('M18.A09', { id: f.id, data: { Name: 'Alice', Email: 'nobody@nowhere.test' } });
    expect(anon.contactId).toBeNull();
  });

  it('submission checks checkbox, date and length/pattern rules', async () => {
    const f = await run('M18.A01', { name: 'Types', fields: [{ label: 'Agree', type: 'checkbox' }, { label: 'When', type: 'date' }, { label: 'Code', type: 'text' }] });
    await run('M18.A07', { id: f.id, fieldId: 'fld_3', maxLength: 4, pattern: '^[A-Z]+$' });
    await run('M18.A08', { id: f.id });
    await expect(run('M18.A09', { id: f.id, data: { Agree: 'yes', When: '31/12/2026', Code: 'abcdef' } })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(await run('M18.A09', { id: f.id, data: { Agree: 'true', When: '2026-12-31', Code: 'ABCD' } })).toMatchObject({ formId: f.id });
  });

  it('list submissions requires an existing form and filters by contact and window', async () => {
    const form = store.c('forms').all()[0]!;
    const all = await run('M18.A10', { formId: form.id, limit: 200 });
    expect(all.total).toBe(store.c('formSubmissions').count((s) => s.formId === form.id));
    const times = all.items.map((s: { submittedAt: string }) => s.submittedAt);
    expect([...times].sort().reverse()).toEqual(times);
    const cid = all.items.find((s: { contactId: string | null }) => s.contactId)!.contactId as string;
    const byContact = await run('M18.A10', { formId: form.id, contactId: cid, limit: 200 });
    expect(byContact.items.every((s: { contactId: string }) => s.contactId === cid)).toBe(true);
    const cut = times[Math.floor(times.length / 2)] as string;
    const recent = await run('M18.A10', { formId: form.id, submittedFrom: cut, limit: 200 });
    expect(recent.items.every((s: { submittedAt: string }) => s.submittedAt >= cut)).toBe(true);
    await expect(run('M18.A10', { formId: 'frm_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
