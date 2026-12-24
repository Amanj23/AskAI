/** Read templates (config `readTemplates`): each template, and each shape that must keep the summary call. */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ActionDef, Plan, PlanStep, Registry, StepResult } from '../types.ts';
import { toHandle } from '../plan/index.ts';
import { readTemplate } from './templates.ts';

const def = (id: string, kind: ActionDef['kind'], risk: ActionDef['risk'] = 'read'): ActionDef => ({
  id: id as ActionDef['id'], moduleId: 'M01', key: id, name: id, description: '', kind, risk, entity: 'companies',
  input: z.object({}), output: z.unknown(), synonyms: [], idempotent: true, handler: () => null,
});
const actions = [def('M01.A01', 'search'), def('M01.A02', 'custom'), def('M01.A03', 'get'), def('M01.A04', 'create', 'write')];
const registry: Registry = {
  modules: () => [], actions: () => actions, action: (id) => actions.find((a) => a.id === id),
  entityCard: (entity) => ({ entity, fields: [], sample: { id: 'cmp_1' } }),
};

const find = (id: string, extra: Record<string, unknown> = {}): PlanStep => ({ id, action: 'M01.A01', args: {}, label: id, ...extra }) as PlanStep;
const firms = (n: number): { id: string; name: string }[] => Array.from({ length: n }, (_, i) => ({ id: `cmp_${i + 1}`, name: `Firm ${i + 1}` }));
const done = (stepId: string, data: unknown, extra: Partial<NonNullable<StepResult['handle']>> = {}): StepResult =>
  ({ stepId, status: 'done', handle: { ...toHandle(stepId, data), ...extra }, attempts: 1, ms: 0 });
const answer = (steps: PlanStep[], ...results: StepResult[]): string | undefined =>
  readTemplate({ intent: 'x', steps } as Plan, Object.fromEntries(results.map((r) => [r.stepId, r])), registry)?.message;
const one = (data: unknown, extra = {}): string | undefined => answer([find('s1')], done('s1', data, extra));
const filtered: PlanStep = { id: 's2', op: 'filter', from: '$s1', where: [], label: 'f' };

describe('read templates', () => {
  it('states an empty, a single and a short list with the records\' names', () => {
    expect(one({ items: [], total: 0 })).toBe('No companies matched.');
    expect(one({ items: firms(1), total: 1 })).toBe('1 company: Firm 1.');
    expect(one({ items: firms(3), total: 3 })).toBe('3 companies: Firm 1, Firm 2, Firm 3.');
    expect(one([{ id: 'cmp_1', firstName: 'Ana', lastName: 'Ray' }])).toBe('1 company: Ana Ray.');
  });

  it('uses the true total and says when the list is incomplete', () => {
    expect(one({ items: firms(2), total: 60 })).toBe('60 companies. Only 2 were retrieved, so this list is incomplete. First 2: Firm 1, Firm 2.');
    expect(one({ items: firms(12), total: 12 })).toMatch(/^12 companies\. First 10: Firm 1, .*Firm 10\.$/);
  });

  it('counts an operator result, as a floor when its source was cut off', () => {
    const source = done('s1', { items: firms(5), total: 5 });
    expect(answer([find('s1'), filtered], source, done('s2', firms(2)))).toBe('2 companies: Firm 1, Firm 2.');
    const cut = done('s1', { items: firms(5), total: 9000 }, { truncated: true });
    expect(answer([find('s1'), filtered], cut, done('s2', firms(2)))).toMatch(/^At least 2 companies\. .*incomplete/);
    expect(answer([find('s1'), filtered], cut, done('s2', []))).toMatch(/^No companies matched\. .*incomplete/);
  });

  it('states group counts, unless the groups are record ids', () => {
    const group: PlanStep = { id: 's2', op: 'group_count', from: '$s1', by: 'industry', label: 'g' };
    const source = done('s1', { items: firms(3), total: 3 });
    expect(answer([find('s1'), group], source, done('s2', [{ key: 'retail', count: 2 }, { key: null, count: 1 }])))
      .toBe('Companies by industry: retail 2, none 1.');
    expect(answer([find('s1'), group], source, done('s2', [{ key: 'usr_1', count: 3 }]))).toBeUndefined();
  });

  it('keeps at most three names in the turn note', () => {
    const t = readTemplate({ intent: 'x', steps: [find('s1')] }, { s1: done('s1', firms(8)) }, registry);
    expect(t?.note).toBe('8 companies. First 3: Firm 1, Firm 2, Firm 3.');
  });

  it('leaves every other shape to the summary', () => {
    const list = done('s1', firms(2));
    // two results to relate or compare
    expect(answer([find('s1'), find('s2')], list, done('s2', firms(1)))).toBeUndefined();
    // computed rows, a single record, a named-record lookup, a write, a failure
    expect(answer([{ ...find('s1'), action: 'M01.A02' } as PlanStep], list)).toBeUndefined();
    expect(answer([{ ...find('s1'), action: 'M01.A03' } as PlanStep], done('s1', firms(1)[0]))).toBeUndefined();
    expect(answer([find('s1', { expect: 'one' })], done('s1', firms(1)))).toBeUndefined();
    expect(answer([{ ...find('s1'), action: 'M01.A04' } as PlanStep], list)).toBeUndefined();
    expect(answer([find('s1')], { stepId: 's1', status: 'failed', attempts: 1, ms: 0 })).toBeUndefined();
    // rows without a name, rows of another entity, a ranking
    expect(one([{ id: 'cmp_1' }])).toBeUndefined();
    expect(one([{ id: 'con_1', name: 'A' }])).toBeUndefined();
    expect(answer([find('s1'), { id: 's2', op: 'limit', from: '$s1', n: 1, label: 'l' }], list, done('s2', firms(1)))).toBeUndefined();
  });
});
