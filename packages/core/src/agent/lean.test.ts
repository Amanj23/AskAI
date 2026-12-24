/** Leaner planner output (config `leanPlan`): the prompt asks for no labels and code builds them. */
import { describe, expect, it } from 'vitest';
import type { Plan, PlanStep, Registry } from '../types.ts';
import { LEAN_PLANNER_SYSTEM, planJson, stepLabel } from './lean.ts';

const registry = { action: () => ({ name: 'Search things' }) } as unknown as Registry;
const label = (step: unknown): string => stepLabel(step as PlanStep, registry);

describe('lean plan', () => {
  it('asks for no labels', () => {
    expect(LEAN_PLANNER_SYSTEM).not.toContain('"label":');
    expect(LEAN_PLANNER_SYSTEM).toContain('Write no "label"');
  });

  it('labels an action step with its name and literal arguments', () => {
    expect(label({ id: 's1', action: 'M01.A01', args: { query: 'Liz Martinez', limit: 25 } })).toBe('Search things · Liz Martinez');
    expect(label({ id: 's2', action: 'M01.A01', forEach: '$s1', args: { id: '$item.id', ownerId: 'usr_1', dueAt: '@today', title: 'Call {{item.name}}' } }))
      .toBe('Search things (each)');
  });

  it('labels operator steps', () => {
    expect(label({ id: 's2', op: 'filter', from: '$s1', where: [{ field: 'status', op: 'in', value: ['new', 'contacted'] }, { field: 'due', op: 'exists' }] }))
      .toBe('Filter: status in new, contacted; due exists');
    expect(label({ id: 's2', op: 'group_count', from: '$s1', by: 'source' })).toBe('Count by source');
  });

  it('drops labels from plan JSON only when lean', () => {
    const plan = { intent: 'x', steps: [{ id: 's1', action: 'M01.A01', args: {}, label: 'L' }] } as Plan;
    expect(planJson(plan, true)).not.toContain('label');
    expect(planJson(plan, false)).toBe(JSON.stringify(plan));
  });
});
