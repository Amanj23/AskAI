import { describe, expect, it } from 'vitest';
import { createSeededStore } from '@askai/store';
import { checkAssertions, deepMatch } from './assertions.ts';

describe('date-times compare by instant', () => {
  it.each([
    ['2027-01-05T10:00:00.000+05:30', '2027-01-05T10:00:00+05:30'],
    ['2027-01-05T04:30:00Z', '2027-01-05T10:00:00+05:30'],
  ])('%s equals %s, also nested', (actual, expected) => {
    expect(deepMatch(actual, expected)).toBe(true);
    expect(deepMatch({ at: [actual] }, { at: [expected] })).toBe(true);
  });

  it('keeps different instants and all other values different', () => {
    expect(deepMatch('2027-01-05T10:00:00Z', '2027-01-05T10:00:00+05:30')).toBe(false);
    expect(deepMatch('2027-01-05T10:00:00.001+05:30', '2027-01-05T10:00:00+05:30')).toBe(false);
    expect(deepMatch('2027-01-05', '2027-01-05T00:00:00Z')).toBe(false);
    expect(deepMatch('Abc', 'abc')).toBe(false);
  });

  it('applies to matches and to where conditions', () => {
    const store = createSeededStore();
    const task = store.c('tasks').all()[0]!;
    store.c('tasks').update(task.id, { dueAt: '2027-01-05T10:00:00.000+05:30' });
    const at = '2027-01-05T04:30:00Z';
    const results = checkAssertions([
      { collection: 'tasks', id: task.id, matches: { dueAt: at } },
      ...(['eq', 'gte', 'lte', 'gt', 'lt'] as const).map((op) => ({ collection: 'tasks', where: [{ field: 'id', op: 'eq' as const, value: task.id }, { field: 'dueAt', op, value: at }], count: { eq: 1 } })),
    ], store, { hash: store.hash(), outbox: 0 });
    expect(results.map((r) => r.ok)).toEqual([true, true, true, true, false, false]);
  });
});
