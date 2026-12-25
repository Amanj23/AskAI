/**
 * Plan DSL contract tests (C3.2): written first by the lead; the implementation must satisfy them.
 * Covers $ref resolution, symbolic dates, templates, operators, and plan validation + parallel waves.
 * Design: docs/DESIGN.md §4, DECISIONS D-06 (spike F3 $last refs, F7 dot paths and [n] indexes).
 */
import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import type { ActionDef, Clock, Plan, Registry, ResultHandle } from '../types.ts';
import { resolveRef, resolveArgs, toHandle, type RefEnv } from './refs.ts';
import { runOp } from './ops.ts';
import { validatePlan } from './validate.ts';

const clock: Clock = { now: () => new Date('2026-12-17T10:00:00+05:30'), timeZone: 'Asia/Kolkata' };

const leads = [
  { id: 'led_1', contactId: 'con_1', name: 'Ana', source: 'facebook_ads', createdAt: '2026-12-08T09:00:00+05:30', relatedEntity: { entity: 'contacts', id: 'con_1' } },
  { id: 'led_2', contactId: 'con_2', name: 'Bo', source: 'google_ads', createdAt: '2026-12-09T09:00:00+05:30', relatedEntity: null },
  { id: 'led_3', contactId: 'con_3', name: 'Cy', source: 'facebook_ads', createdAt: '2026-12-15T09:00:00+05:30', relatedEntity: null },
  { id: 'led_4', contactId: 'con_2', name: 'Bo again', source: 'referral', createdAt: '2026-12-10T09:00:00+05:30', relatedEntity: null },
];
const handle = (stepId: string, data: unknown): ResultHandle => toHandle(stepId, data);
const env = (extra: Partial<RefEnv> = {}): RefEnv => ({
  steps: {
    s1: handle('s1', { items: leads, total: 4 }),
    s2: handle('s2', { items: [{ id: 'cnv_9', contactId: 'con_1' }], total: 1 }),
    s3: handle('s3', { id: 'tem_1', name: 'Sales', memberIds: ['usr_5', 'usr_6'] }),
  },
  last: { created: { s8: ['tsk_201', 'tsk_202'] }, updated: { s7: ['led_1'] } },
  ...extra,
});

describe('toHandle', () => {
  it('list results: { items, total } or a bare array', () => {
    const h = handle('s1', { items: leads, total: 40 });
    expect(h).toMatchObject({ stepId: 's1', kind: 'list', count: 4, ids: ['led_1', 'led_2', 'led_3', 'led_4'] });
    expect(h.preview.length).toBeLessThanOrEqual(3); // CLAUDE.md rule 4
    expect(handle('x', leads).kind).toBe('list');
  });
  it('record, scalar and none', () => {
    expect(handle('s3', { id: 'tem_1', name: 'Sales' })).toMatchObject({ kind: 'record', count: 1, ids: ['tem_1'] });
    expect(handle('s4', 42)).toMatchObject({ kind: 'scalar', count: 1, ids: [] });
    expect(handle('s5', undefined)).toMatchObject({ kind: 'none', count: 0 });
  });
  it('preview rows are trimmed to scalar fields (no nested blobs, long strings cut)', () => {
    const h = handle('s', [{ id: 'a', big: { deep: { x: 1 } }, note: 'x'.repeat(500), n: 3 }]);
    const row = h.preview[0]!;
    expect(row.id).toBe('a');
    expect(row.n).toBe(3);
    expect(String(row.note).length).toBeLessThanOrEqual(120);
    expect(JSON.stringify(row).length).toBeLessThan(400);
  });
});

describe('resolveRef', () => {
  it('whole step result and list items', () => {
    expect(resolveRef('$s1', env())).toEqual(leads); // a list step resolves to its items
    expect(resolveRef('$s3', env())).toMatchObject({ id: 'tem_1' });
  });
  it('projection with [*], nested dot paths and [n] indexes (F7)', () => {
    expect(resolveRef('$s1.items[*].contactId', env())).toEqual(['con_1', 'con_2', 'con_3', 'con_2']);
    expect(resolveRef('$s1[*].contactId', env())).toEqual(['con_1', 'con_2', 'con_3', 'con_2']); // items implied
    expect(resolveRef('$s1.items[0].name', env())).toBe('Ana');
    expect(resolveRef('$s1.items[*].relatedEntity.id', env())).toEqual(['con_1']); // undefined/null dropped
    expect(resolveRef('$s3.memberIds', env())).toEqual(['usr_5', 'usr_6']);
  });
  it('handle fields: count and ids', () => {
    expect(resolveRef('$s1.count', env())).toBe(4);
    expect(resolveRef('$s1.ids', env())).toEqual(['led_1', 'led_2', 'led_3', 'led_4']);
  });
  it('$item inside forEach', () => {
    const e = env({ item: leads[0] });
    expect(resolveRef('$item', e)).toBe(leads[0]);
    expect(resolveRef('$item.contactId', e)).toBe('con_1');
    expect(() => resolveRef('$item.id', env())).toThrow(/\$item/);
  });
  it('$last refers to the previous executed plan (F3)', () => {
    expect(resolveRef('$last.s8.created', env())).toEqual(['tsk_201', 'tsk_202']);
    expect(resolveRef('$last.s7.updated', env())).toEqual(['led_1']);
    expect(resolveRef('$last.s9.created', env())).toEqual([]);
  });
  it('unknown step is an error that names the step', () => {
    expect(() => resolveRef('$s99.items', env())).toThrow(/s99/);
  });
});

describe('resolveArgs', () => {
  it('resolves refs, symbolic dates and templates, deeply; leaves literals alone', () => {
    const out = resolveArgs({
      contactIds: '$s1.items[*].contactId',
      createdFrom: '@lastWeek.start',
      title: 'Follow up with {{item.name}} ({{item.source}})',
      nested: { ownerId: '$item.ownerId', when: '@tomorrow', keep: 'plain text', n: 5 },
      list: ['$item.id', 'literal'],
      email: 'ana@example.com',
    }, env({ item: { ...leads[0], ownerId: 'usr_5' } }), clock);
    expect(out).toEqual({
      contactIds: ['con_1', 'con_2', 'con_3', 'con_2'],
      createdFrom: '2026-12-07T00:00:00.000+05:30',
      title: 'Follow up with Ana (facebook_ads)',
      nested: { ownerId: 'usr_5', when: '2026-12-18T00:00:00.000+05:30', keep: 'plain text', n: 5 },
      list: ['led_1', 'literal'],
      email: 'ana@example.com',
    });
  });
  it('templates can reference steps too, and missing values render empty', () => {
    expect(resolveArgs({ t: 'Team {{s3.name}}: {{item.nope}}' }, env({ item: {} }), clock)).toEqual({ t: 'Team Sales: ' });
  });
  it('a string that merely contains $ or @ is not a ref', () => {
    expect(resolveArgs({ a: 'costs $5', b: 'mail me @ noon', c: 'user@example.com' }, env(), clock)).toEqual({ a: 'costs $5', b: 'mail me @ noon', c: 'user@example.com' });
  });
});

describe('operators', () => {
  const run = (step: Parameters<typeof runOp>[0], e = env()) => runOp(step, e, clock);

  it('filter uses shared filter semantics with symbolic dates', () => {
    const h = run({ id: 'f', op: 'filter', from: '$s1', where: [{ field: 'source', op: 'eq', value: 'facebook_ads' }, { field: 'createdAt', op: 'lte', value: '@lastWeek.end' }], label: 'fb last week' });
    expect(h.ids).toEqual(['led_1']);
    expect(h.kind).toBe('list');
  });

  it('exclude by field against id lists or object lists from several refs', () => {
    const e = env();
    e.steps.s4 = handle('s4', { items: [{ id: 'apt_1', contactId: 'con_3' }], total: 1 });
    const h = run({ id: 'x', op: 'exclude', from: '$s1', by: 'contactId', in: ['$s2.items[*].contactId', '$s4'], label: 'drop replied/booked' }, e);
    expect(h.ids).toEqual(['led_2', 'led_4']);
  });

  it('intersect keeps only matches', () => {
    const h = run({ id: 'i', op: 'intersect', from: '$s1', by: 'contactId', with: ['$s2.items[*].contactId'], label: 'i' });
    expect(h.ids).toEqual(['led_1']);
  });

  it('pick, dedupe, sort, limit', () => {
    expect(run({ id: 'p', op: 'pick', from: '$s1', fields: ['id', 'name'], label: 'p' }).data).toEqual(leads.map((l) => ({ id: l.id, name: l.name })));
    expect(run({ id: 'd', op: 'dedupe', from: '$s1', by: 'contactId', label: 'd' }).ids).toEqual(['led_1', 'led_2', 'led_3']);
    expect(run({ id: 's', op: 'sort', from: '$s1', by: 'createdAt', dir: 'desc', label: 's' }).ids).toEqual(['led_3', 'led_4', 'led_2', 'led_1']);
    expect(run({ id: 'l', op: 'limit', from: '$s1', n: 2, label: 'l' }).ids).toEqual(['led_1', 'led_2']);
  });

  it('group_count returns { key, count } rows', () => {
    expect(run({ id: 'g', op: 'group_count', from: '$s1', by: 'source', label: 'g' }).data).toEqual([
      { key: 'facebook_ads', count: 2 }, { key: 'google_ads', count: 1 }, { key: 'referral', count: 1 },
    ]);
  });

  it('assign_round_robin is deterministic and even (spread ≤ 1)', () => {
    const h = run({ id: 'r', op: 'assign_round_robin', items: '$s1', to: '$s3.memberIds', as: 'assigneeId', label: 'r' });
    expect((h.data as { assigneeId: string }[]).map((x) => x.assigneeId)).toEqual(['usr_5', 'usr_6', 'usr_5', 'usr_6']);
    expect(h.ids).toEqual(['led_1', 'led_2', 'led_3', 'led_4']);
  });

  it('assign_round_robin with no assignees fails with GUARD_FAILED', () => {
    const e = env();
    e.steps.s5 = handle('s5', { items: [], total: 0 });
    expect(() => run({ id: 'r', op: 'assign_round_robin', items: '$s1', to: '$s5[*].userId', as: 'a', label: 'r' }, e)).toThrow(expect.objectContaining({ code: 'GUARD_FAILED' }));
  });

  it('if evaluates a condition on a ref and reports the branch', () => {
    const t = run({ id: 'c', op: 'if', cond: { subject: '$s1.count', field: '', op: 'gt', value: 3 }, then: ['s9'], else: ['s10'], label: 'c' });
    expect(t.data).toEqual({ branch: 'then', steps: ['s9'] });
    const f = run({ id: 'c', op: 'if', cond: { subject: '$s2.count', field: '', op: 'gt', value: 3 }, then: ['s9'], else: ['s10'], label: 'c' });
    expect(f.data).toEqual({ branch: 'else', steps: ['s10'] });
  });

  it('operators never mutate their inputs', () => {
    const before = JSON.stringify(leads);
    run({ id: 'r', op: 'assign_round_robin', items: '$s1', to: '$s3.memberIds', as: 'assigneeId', label: 'r' });
    run({ id: 's', op: 'sort', from: '$s1', by: 'name', dir: 'asc', label: 's' });
    expect(JSON.stringify(leads)).toBe(before);
  });
});

/* ---------------- validation ---------------- */

const act = (id: `M${number}.A${number}`, input: z.ZodType): ActionDef => ({
  id, moduleId: id.split('.')[0] as `M${number}`, key: id, name: id, description: id, kind: 'custom', risk: 'read', entity: 'x',
  input, output: z.unknown(), synonyms: [], idempotent: true, handler: () => null,
});
const registry: Registry = (() => {
  const defs = [
    act('M03.A03', z.object({ createdFrom: z.string().optional(), sources: z.array(z.string()).optional(), limit: z.number().optional() })),
    act('M11.A02', z.object({ contactIds: z.array(z.string()).optional() })),
    act('M49.A09', z.object({ teamId: z.string() })),
    act('M06.A01', z.object({ title: z.string(), ownerId: z.string().optional(), relatedEntity: z.object({ entity: z.string(), id: z.string() }).optional() })),
  ];
  return { modules: () => [], action: (id) => defs.find((d) => d.id === id), actions: () => defs, entityCard: () => undefined };
})();

const goodPlan: Plan = {
  intent: 'follow up quiet leads',
  steps: [
    { id: 's1', action: 'M03.A03', args: { createdFrom: '@lastWeek.start' }, label: 'leads last week' },
    { id: 's2', action: 'M11.A02', args: { contactIds: '$s1.items[*].contactId' }, label: 'replies' },
    { id: 's3', action: 'M49.A09', args: { teamId: 'tem_1' }, label: 'workload' },
    { id: 's4', op: 'exclude', from: '$s1', by: 'contactId', in: ['$s2.items[*].contactId'], label: 'quiet' },
    { id: 's5', op: 'filter', from: '$s3', where: [{ field: 'available', op: 'eq', value: true }], label: 'available reps' },
    { id: 's6', op: 'assign_round_robin', items: '$s4', to: '$s5[*].userId', as: 'ownerId', label: 'assign' },
    { id: 's7', action: 'M06.A01', forEach: '$s6', args: { title: 'Follow up {{item.name}}', ownerId: '$item.ownerId', relatedEntity: { entity: 'leads', id: '$item.id' } }, label: 'tasks' },
  ],
};

describe('validatePlan', () => {
  it('accepts a good plan and computes parallel waves from refs', () => {
    const r = validatePlan(goodPlan, registry);
    expect(r.errors).toEqual([]);
    expect(r.ok).toBe(true);
    // s1 and s3 have no deps → same first wave; s2,s5 next; then s4; s6; s7
    expect(r.waves).toEqual([['s1', 's3'], ['s2', 's5'], ['s4'], ['s6'], ['s7']]);
  });

  it('dependsOn adds ordering beyond refs', () => {
    const p: Plan = { intent: 'x', steps: [
      { id: 's1', action: 'M49.A09', args: { teamId: 't' }, label: 'a' },
      { id: 's2', action: 'M49.A09', args: { teamId: 't' }, dependsOn: ['s1'], label: 'b' },
    ] };
    expect(validatePlan(p, registry).waves).toEqual([['s1'], ['s2']]);
  });

  it('reports every problem with the step id', () => {
    const bad: Plan = { intent: 'bad', steps: [
      { id: 's1', action: 'M99.A01', args: {}, label: 'unknown action' },
      { id: 's2', action: 'M03.A03', args: { nope: 1, sources: '$s5.items' }, label: 'unknown arg + forward ref' },
      { id: 's2', action: 'M49.A09', args: { teamId: 'x' }, label: 'duplicate id' },
      { id: 's4', action: 'M06.A01', args: { title: '$item.name' }, label: '$item outside forEach' },
      { id: 's5', op: 'limit', from: '$s1', n: 1, label: 'fine' },
      // @ts-expect-error unknown operator on purpose
      { id: 's6', op: 'explode', from: '$s1', label: 'unknown op' },
      { id: 's7', action: 'M06.A01', forEach: 'not-a-ref', args: { title: 'x' }, label: 'bad forEach' },
      { id: 's8', action: 'M06.A01', args: { title: 'x', ownerId: '@someday' }, label: 'bad date' },
    ] };
    const r = validatePlan(bad, registry);
    expect(r.ok).toBe(false);
    const msgs = r.errors.map((e) => `${e.stepId}:${e.code}`);
    expect(msgs).toEqual(expect.arrayContaining([
      's1:UNKNOWN_ACTION', 's2:UNKNOWN_ARG', 's2:FORWARD_REF', 's2:DUPLICATE_ID', 's4:ITEM_OUTSIDE_FOREACH',
      's6:UNKNOWN_OP', 's7:BAD_FOREACH', 's8:BAD_DATE',
    ]));
    for (const e of r.errors) expect(e.message.length).toBeGreaterThan(5); // human-readable, fed back to the planner for repair
  });

  it('rejects a malformed date that starts like a date word (D-38), but not ordinary text starting with @', () => {
    const step = (v: string): Plan => ({ intent: 'x', steps: [{ id: 's1', action: 'M06.A01', args: { title: v, dueAt: v }, label: 'x' }] });
    expect(validatePlan(step('@tomorrow 15:00 Asia/Kolkata'), registry).errors.map((e) => e.code)).toContain('BAD_DATE');
    expect(validatePlan(step('@tomorrow 15:00'), registry).errors.filter((e) => e.code === 'BAD_DATE')).toEqual([]);
    expect(validatePlan({ intent: 'x', steps: [{ id: 's1', action: 'M06.A01', args: { title: '@acme thanks for the order' }, label: 'x' }] }, registry).errors).toEqual([]);
  });

  it('a replan waits for the steps in its `after` list (plain ids, not $refs)', () => {
    const p: Plan = { intent: 'x', steps: [
      { id: 's1', action: 'M49.A09', args: { teamId: 't' }, label: 'a' },
      { id: 's2', action: 'M06.A01', forEach: '$s1', args: { title: 'x' }, label: 'write' },
      { id: 's3', op: 'replan', after: ['s2'], reason: 'look at what was created', label: 'rethink' },
    ] };
    const r = validatePlan(p, registry);
    expect(r.deps['s3']).toEqual(['s2']);
    expect(r.waves).toEqual([['s1'], ['s2'], ['s3']]);
    const bad = validatePlan({ intent: 'x', steps: [{ id: 's1', op: 'replan', after: ['s9'], reason: 'r', label: 'x' }] }, registry);
    expect(bad.errors.map((e) => e.code)).toContain('FORWARD_REF');
  });

  it('detects dependency cycles', () => {
    const p: Plan = { intent: 'x', steps: [
      { id: 's1', action: 'M49.A09', args: { teamId: 't' }, dependsOn: ['s2'], label: 'a' },
      { id: 's2', action: 'M49.A09', args: { teamId: 't' }, dependsOn: ['s1'], label: 'b' },
    ] };
    expect(validatePlan(p, registry).errors.map((e) => e.code)).toContain('CYCLE');
  });

  it('empty plans are invalid', () => {
    expect(validatePlan({ intent: 'x', steps: [] }, registry).errors.map((e) => e.code)).toContain('EMPTY_PLAN');
  });

  it('$last refs and @dates inside nested args are valid', () => {
    const p: Plan = { intent: 'x', steps: [
      { id: 's1', action: 'M06.A01', forEach: '$last.s8.created', args: { title: 'x {{item}}', relatedEntity: { entity: 'tasks', id: '$item' } }, label: 'a' },
    ] };
    expect(validatePlan(p, registry).errors).toEqual([]);
  });
});


describe('preview rows keep one level of nesting (D-40)', () => {
  it('shows aggregates such as per-group counts, at most 3 items plus a total, and nothing deeper', () => {
    const groups = ['fb', 'organic', 'google', 'event', 'partner'].map((key, i) => ({ key, count: 10 - i, deep: { x: 1 } }));
    const h = toHandle('s1', { count: 33, groups, owner: { id: 'u1', name: 'Ana', team: { id: 't' } }, matrix: [[1, 2]] });
    expect(h.preview[0]).toEqual({
      count: 33,
      groups: [{ key: 'fb', count: 10 }, { key: 'organic', count: 9 }, { key: 'google', count: 8 }],
      groupsTotal: 5,
      owner: { id: 'u1', name: 'Ana' },
    });
  });
});


describe('a reference that resolves to nothing leaves the argument unset (D-48)', () => {
  it('drops ref-valued keys that resolve to null/undefined, keeps literal nulls', () => {
    const env: RefEnv = { steps: {}, item: { id: 'led_1', ownerId: null } } as unknown as RefEnv;
    const clock = { now: () => new Date('2026-12-17T10:00:00+05:30'), timeZone: 'Asia/Kolkata' };
    expect(resolveArgs({ title: 'x', ownerId: '$item.ownerId', dueAt: null, nested: { by: '$item.missing', id: '$item.id' } }, env, clock))
      .toEqual({ title: 'x', dueAt: null, nested: { id: 'led_1' } });
  });
});
