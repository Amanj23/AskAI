/** Paged lists: a fake search action, so only the input schema tells the executor it can follow pages. */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ActionError, type ActionDef, type Clock, type Plan, type Registry, type StepResult } from '../types.ts';
import { execute, type ExecuteOptions } from './executor.ts';
import { MAX_PAGED_ROWS, needsAllRows } from './paging.ts';
import { confirmationFor } from '../policy/confirm.ts';

const clock: Clock = { now: () => new Date('2026-12-17T10:00:00+05:30'), timeZone: 'Asia/Kolkata' };

function setup(matches: number, failAtOffset?: number) {
  const offsets: number[] = [];
  const touched: string[] = [];
  let failed = false;
  const base = { moduleId: 'M01' as const, synonyms: [] as string[], entity: 'x', idempotent: true, output: z.unknown() };
  const search: ActionDef = {
    ...base, id: 'M01.A01', key: 'find', name: 'find', description: '', kind: 'search', risk: 'read',
    input: z.object({ limit: z.number().int().max(200).default(25), offset: z.number().int().default(0) }),
    handler: (i) => {
      const { limit, offset } = i as { limit: number; offset: number };
      offsets.push(offset);
      if (offset === failAtOffset && !failed) { failed = true; throw new ActionError('TIMEOUT', 'slow'); }
      const n = Math.max(0, Math.min(limit, matches - offset));
      return { items: Array.from({ length: n }, (_, k) => ({ id: `r_${offset + k}` })), total: matches };
    },
  };
  const touch: ActionDef = {
    ...base, id: 'M01.A02', key: 'touch', name: 'touch', description: '', kind: 'patch', risk: 'write',
    input: z.object({ id: z.string() }),
    handler: (i) => { touched.push((i as { id: string }).id); return i; },
  };
  const defs = [search, touch];
  const registry: Registry = { modules: () => [], action: (id) => defs.find((d) => d.id === id), actions: () => defs, entityCard: () => undefined };
  const opts = (extra: Partial<ExecuteOptions> = {}): ExecuteOptions => ({
    registry, clock, turnId: 't1', planId: 'p1',
    makeContext: () => ({ store: {}, clock, actor: { userId: 'u', name: 'A', role: 'admin' } }),
    recordChanges: async (fn) => ({ value: await fn(), changes: { created: [], updated: [], deleted: [], external: [] } }),
    retry: { max: 2, backoffMs: 0 },
    ...extra,
  });
  return { opts, offsets, touched, registry };
}

const writeAll = (args: Record<string, unknown> = {}): Plan => ({ intent: 'x', steps: [
  { id: 's1', action: 'M01.A01', args, label: 'find' },
  { id: 's2', action: 'M01.A02', forEach: '$s1', args: { id: '$item.id' }, label: 'touch' },
] });

describe('paged reads', () => {
  it('follows pages when a later step uses the list, retrying a failed page', async () => {
    const { opts, touched, offsets } = setup(450, 225);
    const r = await execute(writeAll(), opts());
    expect(r.results.s1!.handle).toMatchObject({ count: 450 });
    expect(r.results.s1!.handle!.total).toBeUndefined();
    expect(new Set(touched).size).toBe(450);
    expect(offsets).toEqual([0, 25, 225, 0, 25, 225, 425]);
  });

  it('reads one page, and reports the total, when nothing else needs the rows', async () => {
    const { opts, offsets } = setup(450);
    const r = await execute({ intent: 'x', steps: [{ id: 's1', action: 'M01.A01', args: {}, label: 'find' }] }, opts());
    expect(r.results.s1!.handle).toMatchObject({ count: 25, total: 450 });
    expect(offsets).toEqual([0]);
  });

  it('stops at the cap and says so on the handle, through operators, and on the confirmation card', async () => {
    const { opts, registry } = setup(MAX_PAGED_ROWS + 300);
    const plan: Plan = { intent: 'x', steps: [
      { id: 's1', action: 'M01.A01', args: {}, label: 'find' },
      { id: 's2', op: 'sort', from: '$s1', by: 'id', dir: 'asc', label: 'sort' },
      { id: 's3', action: 'M01.A02', forEach: '$s2', args: { id: '$item.id' }, label: 'touch' },
    ] };
    const r = await execute(plan, opts({ readsOnly: true }));
    expect(r.results.s1!.handle).toMatchObject({ count: MAX_PAGED_ROWS, total: MAX_PAGED_ROWS + 300, truncated: true });
    expect(r.results.s2!.handle).toMatchObject({ count: MAX_PAGED_ROWS, truncated: true });
    expect(r.writeTargets).toEqual({ s3: MAX_PAGED_ROWS });
    const handles = Object.fromEntries(Object.values(r.results).flatMap((x: StepResult) => (x.handle ? [[x.stepId, x.handle]] : [])));
    const card = confirmationFor({ plan, planId: 'p', registry, writeTargets: r.writeTargets!, previewHandles: handles });
    expect(card!.preview[0]!.label).toContain('incomplete');
  });

  it('keeps an explicit page limit as "the first N" and marks the list truncated', async () => {
    const { opts, touched } = setup(450);
    const r = await execute(writeAll({ limit: 5 }), opts());
    expect(touched).toHaveLength(5);
    expect(r.results.s1!.handle).toMatchObject({ count: 5, total: 450, truncated: true });
    expect(r.results.s2!.handle!.truncated).toBe(true);
  });

  it('re-reads a carried-over first page when the revised plan needs every row', async () => {
    const { opts } = setup(450);
    const first = await execute({ intent: 'x', steps: [{ id: 's1', action: 'M01.A01', args: {}, label: 'find' }] }, opts());
    const second = await execute(writeAll(), opts({ resume: first.results }));
    expect(second.results.s1!.handle!.count).toBe(450);
  });

  it('knows which references need the whole list', () => {
    const uses = (v: string): boolean => needsAllRows({ intent: 'x', steps: [
      { id: 's1', action: 'M01.A01', args: {}, label: 'find' },
      { id: 's2', action: 'M01.A02', args: { id: v }, label: 'use $s1' },
    ] }, 's1');
    expect(['$s1', '$s1.items[*].id', '$s1[*].id', '$s1.ids', '{{s1.items[*].id}}'].map(uses)).toEqual([true, true, true, true, true]);
    expect(['$s1.count', '$s1.items[0].id', '$s1[0]', '$s10', 'plain'].map(uses)).toEqual([false, false, false, false, false]);
  });
});
