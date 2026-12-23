/** D-28: plans may only name fields that the referenced step declares in its output schema. */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ActionDef, Plan, PlanStep, Registry } from '../types.ts';
import { MAX_PLAN_STEPS, validatePlan } from './validate.ts';
import { outputShape, undeclaredFields, unknownNested } from './shapes.ts';

const lead = z.object({ id: z.string(), contactId: z.string(), name: z.string(), source: z.string(), owner: z.object({ id: z.string() }).nullable() });
const rep = z.object({ userId: z.string(), name: z.string(), available: z.boolean() });
const task = z.object({ id: z.string(), title: z.string(), ownerId: z.string() });

const act = (id: `M${number}.A${number}`, input: z.ZodType, output: z.ZodType): ActionDef => ({
  id, moduleId: id.split('.')[0] as `M${number}`, key: id, name: id, description: id, kind: 'custom', risk: 'read', entity: 'x',
  input, output, synonyms: [], idempotent: true, handler: () => null,
});
const registry: Registry = (() => {
  const defs = [
    act('M03.A03', z.object({ createdFrom: z.string().optional() }), z.object({ items: z.array(lead), total: z.number() })),
    act('M11.A02', z.object({ contactIds: z.array(z.string()).optional() }), z.object({ items: z.array(z.object({ id: z.string(), contactId: z.string() })), total: z.number() })),
    act('M49.A09', z.object({ teamId: z.string() }), z.object({ items: z.array(rep), total: z.number() })),
    act('M06.A01', z.object({ title: z.string(), ownerId: z.string().optional() }), task),
    act('M01.A01', z.object({ q: z.string().optional() }), z.record(z.string(), z.unknown())), // open: never checked
  ];
  return { modules: () => [], action: (id) => defs.find((d) => d.id === id), actions: () => defs, entityCard: () => undefined };
})();

const base: PlanStep[] = [
  { id: 's1', action: 'M03.A03', args: { createdFrom: '@lastWeek.start' }, label: 'leads' },
  { id: 's2', action: 'M11.A02', args: { contactIds: '$s1.items[*].contactId' }, label: 'replies' },
  { id: 's3', action: 'M49.A09', args: { teamId: 'tem_1' }, label: 'workload' },
  { id: 's4', op: 'exclude', from: '$s1', by: 'contactId', in: ['$s2.items[*].contactId'], label: 'quiet' },
  { id: 's5', op: 'filter', from: '$s3', where: [{ field: 'available', op: 'eq', value: true }], label: 'available' },
  { id: 's6', op: 'assign_round_robin', items: '$s4', to: '$s5[*].userId', as: 'repId', label: 'assign' },
  { id: 's7', action: 'M06.A01', forEach: '$s6', args: { title: 'Follow up {{item.name}}', ownerId: '$item.repId' }, label: 'tasks' },
];
const plan = (...extra: PlanStep[]): Plan => ({ intent: 't', steps: [...base, ...extra] });
const codes = (p: Plan): string[] => validatePlan(p, registry).errors.map((e) => `${e.stepId}:${e.code}`);
const swap = (id: string, patch: Partial<PlanStep>): Plan => ({ intent: 't', steps: base.map((s) => (s.id === id ? { ...s, ...patch } as PlanStep : s)) });

describe('field checks against declared outputs', () => {
  it('accepts a plan whose fields all exist, through row-preserving operators and round-robin', () => {
    expect(codes(plan())).toEqual([]);
  });

  it('rejects a misspelt field in a list ref, and lists the real ones', () => {
    const r = validatePlan(swap('s2', { args: { contactIds: '$s1.items[*].contactID' } } as Partial<PlanStep>), registry);
    expect(r.errors.map((e) => e.code)).toEqual(['UNKNOWN_FIELD']);
    expect(r.errors[0]!.message).toContain('"contactID"');
    expect(r.errors[0]!.message).toContain('contactId');
  });

  it('checks operator fields: filter where, exclude by, sort by, pick fields', () => {
    expect(codes(swap('s5', { where: [{ field: 'isAvailable', op: 'eq', value: true }] } as Partial<PlanStep>))).toEqual(['s5:UNKNOWN_FIELD']);
    expect(codes(swap('s4', { by: 'contact' } as Partial<PlanStep>))).toEqual(['s4:UNKNOWN_FIELD']);
    expect(codes(plan({ id: 's8', op: 'sort', from: '$s1', by: 'createdAt', dir: 'desc', label: 'x' }))).toEqual(['s8:UNKNOWN_FIELD']);
    expect(codes(plan({ id: 's8', op: 'pick', from: '$s4', fields: ['name', 'email'], label: 'x' }))).toEqual(['s8:UNKNOWN_FIELD']);
  });

  it('checks $item and {{item.x}} inside forEach against the rows being iterated', () => {
    expect(codes(swap('s7', { args: { title: 'x', ownerId: '$item.ownerId' } } as Partial<PlanStep>))).toEqual(['s7:UNKNOWN_FIELD']);
    expect(codes(swap('s7', { args: { title: 'Follow up {{item.nmae}}' } } as Partial<PlanStep>))).toEqual(['s7:UNKNOWN_FIELD']);
  });

  it('checks the first segment of nested paths only', () => {
    expect(codes(plan({ id: 's8', op: 'filter', from: '$s1', where: [{ field: 'owner.id', op: 'eq', value: 'u' }], label: 'x' }))).toEqual([]);
  });

  it('rejects an unknown field below the first one, and lists the valid ones', () => {
    const r = validatePlan(plan({ id: 's8', action: 'M06.A01', args: { title: '{{s1.items[0].owner.email}}' }, label: 'x' }), registry);
    expect(r.errors.map((e) => e.code)).toEqual(['UNKNOWN_FIELD']);
    expect(r.errors[0]!.message).toContain('"email" of "owner" in s1 rows');
    expect(r.errors[0]!.message).toContain('Available: id.');
    expect(codes(swap('s5', { op: 'filter', from: '$s1', where: [{ field: 'owner.name', op: 'eq', value: 'x' }] } as Partial<PlanStep>))).toContain('s5:UNKNOWN_FIELD');
    expect(codes(swap('s7', { args: { title: 'x', ownerId: '$item.owner.userId' }, forEach: '$s1' } as Partial<PlanStep>))).toEqual(['s7:UNKNOWN_FIELD']);
    expect(codes(plan({ id: 's8', action: 'M06.A01', forEach: '$s1.rows', args: { title: 'x' }, label: 'x' }))).toEqual(['s8:UNKNOWN_FIELD']);
  });

  it('accepts real nested fields, and says nothing below an open object', () => {
    expect(codes(plan({ id: 's8', action: 'M06.A01', args: { title: '{{s1.items[0].owner.id}} {{s1.items[0].name.length}}' }, label: 'x' }))).toEqual([]);
    const loose = outputShape(z.object({ meta: z.record(z.string(), z.unknown()), tags: z.array(z.object({ id: z.string() })), any: z.unknown() }));
    for (const path of ['meta.anything.deeper', 'any.x', 'tags[0].id', 'tags.0.id', 'tags.length']) expect(unknownNested(loose.fields, path)).toBeNull();
    expect(unknownNested(loose.fields, 'tags[*].name')).toMatchObject({ field: 'name', valid: ['id'] });
  });

  it('knows derived shapes: pick narrows, group_count yields key/count, forEach collects outputs, wrapper fields', () => {
    expect(codes(plan(
      { id: 's8', op: 'pick', from: '$s1', fields: ['name'], label: 'x' },
      { id: 's9', op: 'filter', from: '$s8', where: [{ field: 'source', op: 'eq', value: 'fb' }], label: 'x' },
    ))).toEqual(['s9:UNKNOWN_FIELD']);
    expect(codes(plan({ id: 's8', op: 'group_count', from: '$s6', by: 'repId', label: 'x' },
      { id: 's9', op: 'sort', from: '$s8', by: 'count', dir: 'desc', label: 'x' }))).toEqual([]);
    expect(codes(plan({ id: 's8', op: 'filter', from: '$s7', where: [{ field: 'titel', op: 'eq', value: 'x' }], label: 'x' }))).toEqual(['s8:UNKNOWN_FIELD']);
    expect(codes(plan({ id: 's8', action: 'M06.A01', args: { title: '{{s1.total}} leads, {{s1.count}}, {{s1.totl}}' }, label: 'x' }))).toEqual(['s8:UNKNOWN_FIELD']);
  });

  it('skips the check when the output is open (record/unknown)', () => {
    expect(codes(plan(
      { id: 's8', action: 'M01.A01', args: {}, label: 'open' },
      { id: 's9', op: 'filter', from: '$s8', where: [{ field: 'anything', op: 'eq', value: 1 }], label: 'x' },
    ))).toEqual([]);
  });

  it(`caps plan size at ${MAX_PLAN_STEPS} steps`, () => {
    const many: Plan = { intent: 't', steps: Array.from({ length: MAX_PLAN_STEPS + 1 }, (_, i) => ({ id: `s${i + 1}`, action: 'M49.A09', args: { teamId: 't' }, label: 'w' })) };
    expect(codes(many)).toEqual([':TOO_MANY_STEPS']);
  });
});

describe('outputShape / undeclaredFields', () => {
  it('reads list rows, wrapper fields and records; open objects are unknown', () => {
    const s = outputShape(z.object({ items: z.array(lead), total: z.number() }));
    expect(s.list).toBe(true);
    expect([...s.fields!]).toEqual(['id', 'contactId', 'name', 'source', 'owner']);
    expect([...s.top!]).toEqual(['items', 'total']);
    expect(outputShape(task.nullable()).fields?.has('title')).toBe(true);
    expect(outputShape(z.record(z.string(), z.unknown())).fields).toBeNull();
  });

  it('finds fields a value has but the schema does not declare', () => {
    const s = outputShape(z.object({ items: z.array(rep), total: z.number() }));
    expect(undeclaredFields(s, { items: [{ userId: 'u', name: 'n', available: true, secret: 1 }], total: 1 })).toEqual(['items[].secret']);
    expect(undeclaredFields(outputShape(task), { id: 't', title: 'x', ownerId: 'u' })).toEqual([]);
    expect(undeclaredFields(outputShape(z.record(z.string(), z.unknown())), { a: 1 })).toEqual([]);
  });
});
