import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';
import mod from './m10-custom-fields.ts';

let store: Store;
let ctx: HandlerContext<Store>;
beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any

const field = (key: string, entity = 'contacts') => store.c('customFields').find((f) => f.entity === entity && f.key === key)[0]!;

describe('M10 Custom Fields', () => {
  it('has the 10 catalog actions with exact names and D-12 risk tags', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Create custom field', 'Get field definition', 'List fields for module', 'Rename field label', 'Update field help text',
      'Set field validation rules', 'Add dropdown option', 'Retire dropdown option', 'Set record field value', 'Archive custom field',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M10.A02': 'read', 'M10.A03': 'read', 'M10.A01': 'write', 'M10.A09': 'write', 'M10.A08': 'destructive', 'M10.A10': 'destructive' });
  });

  it('create: dropdown needs options, others must not have them; key and label unique; entity must be real', async () => {
    const f = await run('M10.A01', { entity: 'leads', label: 'Region Code', type: 'dropdown', options: ['North', 'South East'] });
    expect(f).toMatchObject({ key: 'region_code', archived: false, validation: null, options: [{ value: 'north', label: 'North', retired: false }, { value: 'south_east', label: 'South East', retired: false }] });
    await expect(run('M10.A01', { entity: 'leads', label: 'Other', type: 'dropdown' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M10.A01', { entity: 'leads', label: 'Other', type: 'text', options: ['x'] })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M10.A01', { entity: 'leads', label: 'Region code 2', key: 'region_code', type: 'text' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M10.A01', { entity: 'leads', label: 'REGION CODE', type: 'text' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M10.A01', { entity: 'nonsense', label: 'X', type: 'text' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(act('M10.A01').input.parseAsync({ entity: 'leads', label: 'X', key: 'Bad Key', type: 'text' })).rejects.toThrow();
  });

  it('list fields for module filters by entity and hides archived', async () => {
    const r = await run('M10.A03', { entity: 'contacts', limit: 200 });
    expect(r.total).toBe(store.c('customFields').count((f) => f.entity === 'contacts' && !f.archived));
    expect(r.items.every((f: { entity: string }) => f.entity === 'contacts')).toBe(true);
    const dd = await run('M10.A03', { entity: 'contacts', type: 'dropdown', limit: 200 });
    expect(dd.items.every((f: { type: string }) => f.type === 'dropdown')).toBe(true);
    await run('M10.A10', { id: field('budget').id });
    expect((await run('M10.A03', { entity: 'contacts', limit: 200 })).total).toBe(r.total - 1);
    expect((await run('M10.A03', { entity: 'contacts', includeArchived: true, limit: 200 })).total).toBe(r.total);
  });

  it('rename label is unique per entity; help text updates', async () => {
    const f = field('budget');
    await expect(run('M10.A04', { id: f.id, label: 'birthday' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await run('M10.A04', { id: f.id, label: 'Annual Budget' })).toMatchObject({ label: 'Annual Budget', key: 'budget' });
    expect(await run('M10.A05', { id: f.id, helpText: 'In USD' })).toMatchObject({ helpText: 'In USD' });
  });

  it('validation rules: only text/number, min<=max, valid regex, null clears', async () => {
    const n = field('budget');
    await expect(run('M10.A06', { id: n.id })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M10.A06', { id: n.id, min: 100, max: 10 })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M10.A06', { id: n.id, pattern: '^x$' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M10.A06', { id: field('birthday').id, min: 1 })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M10.A06', { id: field('lead_source_detail').id, pattern: '([' })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect((await run('M10.A06', { id: n.id, min: 10, max: 500 })).validation).toEqual({ min: 10, max: 500, pattern: null });
    expect((await run('M10.A06', { id: n.id, max: null })).validation).toEqual({ min: 10, max: null, pattern: null });
    expect((await run('M10.A06', { id: n.id, min: null })).validation).toBeNull();
  });

  it('dropdown options: add, duplicate, retire, last-live guard', async () => {
    const f = field('preferred_plan');
    expect(f.options).toHaveLength(3);
    const added = await run('M10.A07', { id: f.id, label: 'Enterprise Plus' });
    expect(added.options.at(-1)).toEqual({ value: 'enterprise_plus', label: 'Enterprise Plus', retired: false });
    await expect(run('M10.A07', { id: f.id, label: 'starter' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M10.A07', { id: field('budget').id, label: 'X' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M10.A08', { id: f.id, value: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const r = await run('M10.A08', { id: f.id, value: 'starter' });
    expect(r.options.find((o: { value: string }) => o.value === 'starter').retired).toBe(true);
    await expect(run('M10.A08', { id: f.id, value: 'starter' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await run('M10.A08', { id: f.id, value: 'growth' });
    await run('M10.A08', { id: f.id, value: 'scale' });
    await expect(run('M10.A08', { id: f.id, value: 'enterprise_plus' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('set record value: typed checks per field type, upsert, clear, required, retired option', async () => {
    const ct = store.c('contacts').find((c) => !c.archived && store.c('customFieldValues').count((v) => v.recordId === c.id) === 0)[0]!;
    const set = (fieldKey: string, value: unknown): Promise<any> => run('M10.A09', { fieldId: field(fieldKey).id, recordId: ct.id, value }); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(await set('budget', 5000)).toMatchObject({ value: 5000, entity: 'contacts', recordId: ct.id });
    await expect(set('budget', 'lots')).rejects.toMatchObject({ code: 'VALIDATION' });
    await run('M10.A06', { id: field('budget').id, min: 0, max: 10000 });
    await expect(set('budget', 20000)).rejects.toMatchObject({ code: 'VALIDATION' });
    const again = await set('budget', 7000);
    expect(store.c('customFieldValues').count((v) => v.fieldId === field('budget').id && v.recordId === ct.id)).toBe(1);
    expect(again.value).toBe(7000);
    await expect(set('birthday', '12/05/1990')).rejects.toMatchObject({ code: 'VALIDATION' });
    expect((await set('birthday', '1990-05-12')).value).toBe('1990-05-12');
    await expect(set('newsletter_opt_in', 'yes')).rejects.toMatchObject({ code: 'VALIDATION' });
    expect((await set('newsletter_opt_in', true)).value).toBe(true);
    await expect(set('preferred_plan', 'platinum')).rejects.toMatchObject({ code: 'VALIDATION' });
    expect((await set('preferred_plan', 'growth')).value).toBe('growth');
    const seg = field('industry_segment');
    const retired = seg.options.find((o) => o.retired)!;
    await expect(run('M10.A09', { fieldId: seg.id, recordId: ct.id, value: retired.value })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect((await set('budget', null)).value).toBeNull();
    store.c('customFields').update(field('birthday').id, { required: true });
    await expect(set('birthday', null)).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M10.A09', { fieldId: field('budget').id, recordId: 'con_9999', value: 1 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(run('M10.A09', { fieldId: field('annual_revenue', 'companies').id, recordId: ct.id, value: 1 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('text pattern validation and archived fields', async () => {
    const t = field('lead_source_detail');
    const ct = store.c('contacts').find((c) => !c.archived)[0]!;
    await run('M10.A06', { id: t.id, pattern: '^[A-Z]{3}$', min: 3 });
    await expect(run('M10.A09', { fieldId: t.id, recordId: ct.id, value: 'abc' })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect((await run('M10.A09', { fieldId: t.id, recordId: ct.id, value: 'ABC' })).value).toBe('ABC');
    await run('M10.A10', { id: t.id });
    await expect(run('M10.A09', { fieldId: t.id, recordId: ct.id, value: 'XYZ' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M10.A10', { id: t.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M10.A05', { id: t.id, helpText: 'x' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    // stored values are kept on archive
    expect(store.c('customFieldValues').count((v) => v.fieldId === t.id && v.recordId === ct.id)).toBe(1);
  });
});
