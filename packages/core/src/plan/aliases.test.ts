import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ActionDef, Clock, Plan, PlanStep, Registry } from '../types.ts';
import { execute } from '../exec/executor.ts';
import { normalizeRecordRefs } from './aliases.ts';
import { resolveRef, toHandle } from './refs.ts';
import { validatePlan } from './validate.ts';

const clock: Clock = { now: () => new Date('2026-12-17T10:00:00Z'), timeZone: 'UTC' };
const record = z.object({ id: z.string(), name: z.string() });

function registry(seen: unknown[]): Registry {
  const act = (id: string, risk: 'read' | 'write', output: z.ZodType, handler: (i: { v?: unknown }) => unknown): ActionDef =>
    ({ id, risk, output, input: z.object({ v: z.unknown() }), entity: 'things', kind: 'custom', idempotent: true, handler }) as unknown as ActionDef;
  let n = 0;
  const defs = [
    act('M01.A01', 'write', record, (i) => ({ id: `thg_${++n}`, name: String(i.v) })),
    act('M01.A02', 'write', record, (i) => { seen.push(i.v); return { id: 'thg_x', name: 'x' }; }),
    act('M01.A03', 'read', record, () => ({ id: 'thg_r', name: 'r' })),
    act('M01.A04', 'write', z.object({ id: z.string(), created: z.string() }), () => ({ id: 'thg_c', created: 'yesterday' })),
    act('M01.A05', 'read', z.object({ items: z.array(record), total: z.number() }), () => ({ items: [{ id: 'thg_one', name: 'Ana' }], total: 1 })),
  ];
  return { action: (id: string) => defs.find((d) => d.id === id), actions: () => defs, modules: () => [], entityCard: () => undefined } as unknown as Registry;
}

const make = (extra: Record<string, unknown> = {}, action = 'M01.A01'): PlanStep => ({ id: 's1', action, args: { v: 'Ana' }, label: 'make', ...extra }) as PlanStep;
const use = (v: unknown): PlanStep => ({ id: 's2', action: 'M01.A02', args: { v }, label: 'use' }) as PlanStep;
const planOf = (...steps: PlanStep[]): Plan => ({ intent: 'x', steps });

async function run(plan: Plan): Promise<unknown[]> {
  const seen: unknown[] = [];
  const r = registry(seen);
  const { plan: next } = normalizeRecordRefs(plan, r);
  expect(validatePlan(next, r).errors).toEqual([]);
  const out = await execute(next, { registry: r, clock, turnId: 't1', planId: 'p1', makeContext: () => ({}) as never, recordChanges: async (fn) => ({ value: await fn(), changes: { created: [], updated: [], deleted: [], external: [] } }) });
  expect(out.status).toBe('done');
  return seen;
}

describe('created/updated on a write step of the same plan', () => {
  it.each(['$s1.created.id', '$s1.created[0].id', '$s1.updated.id', '$s1.updated[0].id', '$s1.id'])('%s is the record’s id', async (ref) => {
    expect(await run(planOf(make(), use(ref)))).toEqual(['thg_1']);
  });

  it.each(['$s1.created', '$s1.created[0]', '$s1.updated'])('%s is the record’s id, as on $last', async (ref) => {
    expect(await run(planOf(make(), use(ref)))).toEqual(['thg_1']);
  });

  it('$s1 alone is still the record', async () => {
    expect(await run(planOf(make(), use('$s1')))).toEqual([{ id: 'thg_1', name: 'Ana' }]);
  });

  it('works inside templates and reports what it rewrote', async () => {
    expect(await run(planOf(make(), use('Hi {{s1.created.name}}')))).toEqual(['Hi Ana']);
    expect(normalizeRecordRefs(planOf(make(), use('$s1.created.id')), registry([])).rewritten).toEqual(['$s1.created.id → $s1.id']);
  });

  it('on a forEach write step means the ids of the records it wrote', async () => {
    const handle = toHandle('s1', [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]);
    const r = registry([]);
    const resolved = (ref: string): unknown => {
      const step = normalizeRecordRefs(planOf(make({ forEach: '$s0' }), use(ref)), r).plan.steps[1] as unknown as { args: { v: string } };
      return resolveRef(step.args.v, { steps: { s1: handle } });
    };
    expect(resolved('$s1.created.id')).toEqual(['a', 'b']);
    expect(resolved('$s1.created[*].id')).toEqual(['a', 'b']);
    expect(resolved('$s1.created[0].id')).toBe('a');
    expect(resolved('$s1.created')).toEqual(['a', 'b']);
  });

  it('leaves a read step, a declared "created" field and $last alone', () => {
    const r = registry([]);
    const read = planOf(make({}, 'M01.A03'), use('$s1.created.id'));
    expect(normalizeRecordRefs(read, r)).toEqual({ plan: read, rewritten: [] });
    expect(validatePlan(read, r).errors.map((e) => e.code)).toEqual(['UNKNOWN_FIELD']);
    expect(normalizeRecordRefs(planOf(make({}, 'M01.A04'), use('$s1.created')), r).rewritten).toEqual([]);
    const last = planOf(make(), use('$last.s1.created[0]'));
    expect(normalizeRecordRefs(last, r).rewritten).toEqual([]);
    expect(resolveRef('$last.s1.created[0]', { steps: {}, last: { created: { s1: ['z'] }, updated: {} } })).toBe('z');
  });
});

describe('a field of an expect-one lookup (D-59)', () => {
  const find = (extra: Record<string, unknown> = { expect: 'one' }): PlanStep => ({ id: 's1', action: 'M01.A05', args: { v: 'Ana' }, label: 'find', ...extra }) as PlanStep;

  it('reads as the field of its one record', async () => {
    expect(await run(planOf(find(), use('$s1.id')))).toEqual(['thg_one']);
    expect(await run(planOf(find(), use('Hello {{s1.name}}')))).toEqual(['Hello Ana']);
  });

  it('reports the rewrite, and leaves the list\'s own fields, other lookups and unknown fields alone', () => {
    const r = registry([]);
    expect(normalizeRecordRefs(planOf(find(), use('$s1.id')), r).rewritten).toEqual(['$s1.id → $s1.items[0].id']);
    for (const [step, ref] of [[find(), '$s1.total'], [find(), '$s1.items[0].id'], [find({}), '$s1.id'], [find(), '$s1.colour']] as const) {
      expect(normalizeRecordRefs(planOf(step, use(ref)), r).rewritten).toEqual([]);
    }
  });
});
