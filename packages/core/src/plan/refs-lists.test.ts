/** List refs inside array literals, and indexed $last refs. */
import { describe, expect, it } from 'vitest';
import type { Clock } from '../types.ts';
import { resolveArgs, toHandle, type RefEnv } from './refs.ts';

const clock: Clock = { now: () => new Date('2026-12-17T10:00:00Z'), timeZone: 'Asia/Kolkata' };
const env: RefEnv = { steps: { s1: toHandle('s1', { items: [{ id: 'con_1', tags: ['a', 'b'] }, { id: 'con_2', tags: ['c'] }] }) } };

describe('a list ref inside an array literal (TF-D)', () => {
  it('is spread into the parent array, alongside literals', () => {
    expect(resolveArgs({ contactIds: ['$s1.items[*].id'] }, env, clock)).toEqual({ contactIds: ['con_1', 'con_2'] });
    expect(resolveArgs({ contactIds: ['con_9', '$s1.items[*].id', '$s1.items[0].id'] }, env, clock)).toEqual({ contactIds: ['con_9', 'con_1', 'con_2', 'con_1'] });
    expect(resolveArgs({ deep: { ids: ['$s1.items[*].id'] } }, env, clock)).toEqual({ deep: { ids: ['con_1', 'con_2'] } });
  });
  it('spreads one level only, and leaves literal nested arrays alone', () => {
    expect(resolveArgs({ a: [['x', 'y'], ['z']] }, env, clock)).toEqual({ a: [['x', 'y'], ['z']] });
    expect(resolveArgs({ a: [['$s1.items[*].id']] }, env, clock)).toEqual({ a: [['con_1', 'con_2']] });
    expect(resolveArgs({ a: ['$s1.items[*].tags'] }, env, clock)).toEqual({ a: [['a', 'b'], ['c']] });
  });
});
