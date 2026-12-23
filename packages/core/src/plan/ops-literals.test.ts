/** exclude / intersect against literal values (TF-K). */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ActionDef, Clock, OpStep, Plan, Registry } from '../types.ts';
import { toHandle, type RefEnv } from './refs.ts';
import { runOp } from './ops.ts';
import { validatePlan } from './validate.ts';

const clock: Clock = { now: () => new Date('2026-12-17T10:00:00Z'), timeZone: 'Asia/Kolkata' };
const rows = [{ id: 'led_1', contactId: 'con_1', score: 1 }, { id: 'led_2', contactId: 'con_2', score: 2 }, { id: 'led_3', contactId: 'con_3', score: 3 }];
const env: RefEnv = { steps: { s1: toHandle('s1', rows), s2: toHandle('s2', [{ contactId: 'con_3' }]) } };
const ids = (step: OpStep): string[] => runOp(step, env, clock).ids;
const exclude = (by: string, values: unknown): OpStep => ({ id: 's3', op: 'exclude', from: '$s1', by, in: values as string[], label: 'x' });
const intersect = (by: string, values: unknown): OpStep => ({ id: 's3', op: 'intersect', from: '$s1', by, with: values as string[], label: 'x' });

describe('a literal list in exclude / intersect', () => {
  it('works for strings and numbers', () => {
    expect(ids(exclude('contactId', ['con_1', 'con_2']))).toEqual(['led_3']);
    expect(ids(intersect('contactId', ['con_1', 'con_2']))).toEqual(['led_1', 'led_2']);
    expect(ids(exclude('score', [2]))).toEqual(['led_1', 'led_3']);
  });
  it('can be mixed with refs, and refs behave as before', () => {
    expect(ids(exclude('contactId', ['con_1', '$s2']))).toEqual(['led_2']);
    expect(ids(intersect('contactId', ['$s2.items[*].contactId']))).toEqual(['led_3']);
    expect(ids(exclude('contactId', '$s2'))).toEqual(['led_1', 'led_2']);
    expect(() => ids(exclude('contactId', ['$s9']))).toThrow(/s9/);
  });
  it('passes validation', () => {
    const def = { id: 'M01.A01', entity: 'leads', input: z.object({}), output: z.unknown() } as unknown as ActionDef;
    const registry: Registry = { modules: () => [], action: () => def, actions: () => [def], entityCard: () => undefined };
    const read = { id: 's1', action: 'M01.A01', args: {}, label: 'x' };
    const steps = [read, { ...exclude('contactId', ['con_1']), id: 's2' }, { ...intersect('contactId', ['con_2']), id: 's3', from: '$s2' }];
    expect(validatePlan({ intent: 'x', steps } as Plan, registry).errors).toEqual([]);
  });
});
