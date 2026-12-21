import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import type { ActionDef, Plan, Registry, RiskLevel } from '../types.ts';
import { toHandle } from '../plan/refs.ts';
import { confirmationFor } from './confirm.ts';

const act = (id: `M${number}.A${number}`, risk: RiskLevel): ActionDef => ({
  id, moduleId: id.split('.')[0] as `M${number}`, key: id, name: id, description: id, kind: 'custom', risk, entity: 'x',
  input: z.object({}).passthrough(), output: z.unknown(), synonyms: [], idempotent: true, handler: () => null,
});
const defs = [act('M03.A03', 'read'), act('M06.A01', 'write'), act('M06.A10', 'destructive'), act('M13.A03', 'external'), act('M13.A01', 'write')];
const registry: Registry = { modules: () => [], action: (id) => defs.find((d) => d.id === id), actions: () => defs, entityCard: () => undefined };

const plan = (steps: Plan['steps']): Plan => ({ intent: 'x', steps });
const read = { id: 's1', action: 'M03.A03', args: {}, label: 'find leads' } as const;

describe('confirmation policy', () => {
  it('reads alone never need confirmation', () => {
    expect(confirmationFor({ plan: plan([read]), planId: 'p', registry, writeTargets: {} })).toBeNull();
  });

  it('a small write (≤ 3 records) does not need confirmation', () => {
    const p = plan([read, { id: 's2', action: 'M06.A01', forEach: '$s1', args: {}, label: 'tasks' }]);
    expect(confirmationFor({ plan: p, planId: 'p', registry, writeTargets: { s2: 3 } })).toBeNull();
  });

  it('bulk writes (> 3 records) need confirmation, with examples from the forEach source', () => {
    const p = plan([read, { id: 's2', action: 'M06.A01', forEach: '$s1', args: {}, label: 'Create follow-up tasks' }]);
    const h = toHandle('s1', { items: [{ id: 'led_1', name: 'Ana' }, { id: 'led_2', name: 'Bo' }, { id: 'led_3', name: 'Cy' }, { id: 'led_4', name: 'Di' }] });
    const c = confirmationFor({ plan: p, planId: 'p1', registry, writeTargets: { s2: 4 }, previewHandles: { s1: h } })!;
    expect(c.reasons).toEqual([{ stepId: 's2', reason: 'bulk', count: 4 }]);
    expect(c.preview).toEqual([{ stepId: 's2', label: 'Create follow-up tasks', count: 4, examples: h.preview }]);
    expect(c.planId).toBe('p1');
  });

  it('destructive and external writes need confirmation even for one record', () => {
    const p = plan([
      { id: 's1', action: 'M06.A10', args: { id: 'tsk_1' }, label: 'Cancel task' },
      { id: 's2', action: 'M13.A03', args: {}, label: 'Send email' },
    ]);
    const c = confirmationFor({ plan: p, planId: 'p', registry, writeTargets: {} })!;
    expect(c.reasons.map((r) => `${r.stepId}:${r.reason}:${r.count}`)).toEqual(['s1:destructive:1', 's2:external:1']);
  });

  it('a step can have several reasons (bulk + external)', () => {
    const p = plan([read, { id: 's2', action: 'M13.A03', forEach: '$s1', args: {}, label: 'Send emails' }]);
    const c = confirmationFor({ plan: p, planId: 'p', registry, writeTargets: { s2: 12 } })!;
    expect(c.reasons.map((r) => r.reason)).toEqual(['external', 'bulk']);
  });

  it('compensating steps of a follow-up always need confirmation (DESIGN §5)', () => {
    const p = plan([{ id: 's1', action: 'M13.A01', args: {}, label: 'Update drafts' }]);
    const c = confirmationFor({ plan: p, planId: 'p', registry, writeTargets: { s1: 1 }, compensatingSteps: ['s1'] })!;
    expect(c.reasons).toEqual([{ stepId: 's1', reason: 'compensating', count: 1 }]);
  });

  it('the preview lists every write step (also non-confirming ones) so the card shows the whole picture', () => {
    const p = plan([
      { id: 's1', action: 'M06.A01', args: {}, label: 'One task' },
      { id: 's2', action: 'M06.A10', args: {}, label: 'Cancel task' },
    ]);
    const c = confirmationFor({ plan: p, planId: 'p', registry, writeTargets: {} })!;
    expect(c.preview.map((x) => x.stepId)).toEqual(['s1', 's2']);
  });

  it('threshold is configurable', () => {
    const p = plan([read, { id: 's2', action: 'M06.A01', forEach: '$s1', args: {}, label: 'tasks' }]);
    expect(confirmationFor({ plan: p, planId: 'p', registry, writeTargets: { s2: 2 }, bulkThreshold: 1 })!.reasons[0]!.reason).toBe('bulk');
  });
});
