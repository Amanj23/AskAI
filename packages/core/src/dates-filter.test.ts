import { describe, it, expect } from 'vitest';
import { resolveSymbolicDate, resolveDatesDeep, isSymbolicDate, toZonedIso } from './dates.ts';
import { matchCond, matchAll, getPath } from './filter.ts';
import type { Clock } from './types.ts';

// Thursday 2026-12-17 10:00 IST (ASSUMPTIONS A-08)
const clock: Clock = { now: () => new Date('2026-12-17T10:00:00+05:30'), timeZone: 'Asia/Kolkata' };
const r = (e: string): string => resolveSymbolicDate(e, clock);

describe('symbolic dates', () => {
  it('recognises valid forms only', () => {
    for (const ok of ['@now', '@today', '@tomorrow', '@lastWeek.start', '@thisWeek.end', '@today-15d', '@today+7d', '@now+24h', '@today-2w', '@lastMonth.start'])
      expect(isSymbolicDate(ok)).toBe(true);
    for (const bad of ['@now+1x', 'today', '@nextYear', '@today-', '2026-12-17']) expect(isSymbolicDate(bad)).toBe(false);
    expect(() => r('@whenever')).toThrow();
  });

  it('day boundaries are local midnight in the business zone', () => {
    expect(r('@now')).toBe('2026-12-17T10:00:00.000+05:30');
    expect(r('@today')).toBe('2026-12-17T00:00:00.000+05:30');
    expect(r('@tomorrow')).toBe('2026-12-18T00:00:00.000+05:30');
    expect(r('@yesterday')).toBe('2026-12-16T00:00:00.000+05:30');
  });

  it('weeks are Monday–Sunday, ends inclusive', () => {
    expect(r('@thisWeek.start')).toBe('2026-12-14T00:00:00.000+05:30');
    expect(r('@thisWeek.end')).toBe('2026-12-20T23:59:59.999+05:30');
    expect(r('@lastWeek.start')).toBe('2026-12-07T00:00:00.000+05:30');
    expect(r('@lastWeek.end')).toBe('2026-12-13T23:59:59.999+05:30');
    expect(r('@nextWeek.start')).toBe('2026-12-21T00:00:00.000+05:30');
  });

  it('months, including year rollover', () => {
    expect(r('@thisMonth.start')).toBe('2026-12-01T00:00:00.000+05:30');
    expect(r('@thisMonth.end')).toBe('2026-12-31T23:59:59.999+05:30');
    expect(r('@lastMonth.start')).toBe('2026-11-01T00:00:00.000+05:30');
    const jan: Clock = { now: () => new Date('2027-01-05T09:00:00+05:30'), timeZone: 'Asia/Kolkata' };
    expect(resolveSymbolicDate('@lastMonth.start', jan)).toBe('2026-12-01T00:00:00.000+05:30');
    expect(resolveSymbolicDate('@thisMonth.end', jan)).toBe('2027-01-31T23:59:59.999+05:30');
  });

  it('offsets', () => {
    expect(r('@today-15d')).toBe('2026-12-02T00:00:00.000+05:30');
    expect(r('@today+7d')).toBe('2026-12-24T00:00:00.000+05:30');
    expect(r('@now+24h')).toBe('2026-12-18T10:00:00.000+05:30');
    expect(r('@now-2d')).toBe('2026-12-15T10:00:00.000+05:30');
    expect(r('@today+1w')).toBe('2026-12-24T00:00:00.000+05:30');
  });

  it('works in a DST zone (calendar days, not 24h blocks)', () => {
    const ny: Clock = { now: () => new Date('2026-03-07T12:00:00-05:00'), timeZone: 'America/New_York' };
    expect(resolveSymbolicDate('@today', ny)).toBe('2026-03-07T00:00:00.000-05:00');
    expect(resolveSymbolicDate('@today+2d', ny)).toBe('2026-03-09T00:00:00.000-04:00'); // after DST starts 8 Mar
  });

  it('resolves deeply and leaves other values alone', () => {
    const out = resolveDatesDeep({ a: '@today', b: ['@tomorrow', 'x', 3], c: { d: '@now' }, e: null }, clock);
    expect(out).toEqual({ a: '2026-12-17T00:00:00.000+05:30', b: ['2026-12-18T00:00:00.000+05:30', 'x', 3], c: { d: '2026-12-17T10:00:00.000+05:30' }, e: null });
  });

  it('formats with the zone offset', () => {
    expect(toZonedIso(new Date('2026-12-17T04:30:00Z'), 'Asia/Kolkata')).toBe('2026-12-17T10:00:00.000+05:30');
  });
});

describe('filters', () => {
  const rec = {
    id: 'led_0001', source: 'facebook_ads', score: 72, createdAt: '2026-12-09T11:00:00.000+05:30',
    ownerId: null, tags: ['vip', 'q4'], relatedEntity: { entity: 'leads', id: 'led_0042' },
    lineItems: [{ qty: 2 }, { qty: 5 }], name: 'Sarah Lee',
  };

  it('getPath supports dot paths and indexes', () => {
    expect(getPath(rec, 'relatedEntity.id')).toBe('led_0042');
    expect(getPath(rec, 'lineItems[1].qty')).toBe(5);
    expect(getPath(rec, 'missing.deep')).toBeUndefined();
  });

  it('eq / neq are case-insensitive for strings and compare dates as instants', () => {
    expect(matchCond(rec, { field: 'source', op: 'eq', value: 'FACEBOOK_ADS' })).toBe(true);
    expect(matchCond(rec, { field: 'createdAt', op: 'eq', value: '2026-12-09T05:30:00.000Z' })).toBe(true);
    expect(matchCond(rec, { field: 'source', op: 'neq', value: 'google_ads' })).toBe(true);
  });

  it('in / nin, including array fields', () => {
    expect(matchCond(rec, { field: 'source', op: 'in', value: ['google_ads', 'facebook_ads'] })).toBe(true);
    expect(matchCond(rec, { field: 'tags', op: 'in', value: ['vip'] })).toBe(true);
    expect(matchCond(rec, { field: 'tags', op: 'nin', value: ['spam'] })).toBe(true);
    expect(matchCond(rec, { field: 'source', op: 'nin', value: ['facebook_ads'] })).toBe(false);
  });

  it('range ops on numbers and dates; null never matches', () => {
    expect(matchCond(rec, { field: 'score', op: 'gt', value: 70 })).toBe(true);
    expect(matchCond(rec, { field: 'score', op: 'lte', value: 70 })).toBe(false);
    expect(matchCond(rec, { field: 'ownerId', op: 'gt', value: 0 })).toBe(false);
    expect(matchCond(rec, { field: 'score', op: 'gt', value: 'abc' })).toBe(false); // type mismatch
  });

  it('resolves symbolic dates in values when given a clock', () => {
    expect(matchCond(rec, { field: 'createdAt', op: 'gte', value: '@lastWeek.start' }, clock)).toBe(true);
    expect(matchCond(rec, { field: 'createdAt', op: 'lte', value: '@lastWeek.end' }, clock)).toBe(true);
    expect(matchCond(rec, { field: 'createdAt', op: 'gte', value: '@thisWeek.start' }, clock)).toBe(false);
  });

  it('exists / contains', () => {
    expect(matchCond(rec, { field: 'ownerId', op: 'exists' })).toBe(false);
    expect(matchCond(rec, { field: 'ownerId', op: 'exists', value: false })).toBe(true);
    expect(matchCond(rec, { field: 'tags', op: 'exists' })).toBe(true);
    expect(matchCond(rec, { field: 'name', op: 'contains', value: 'sarah' })).toBe(true);
    expect(matchCond(rec, { field: 'tags', op: 'contains', value: 'q4' })).toBe(true);
  });

  it('matchAll is AND', () => {
    expect(matchAll(rec, [{ field: 'source', op: 'eq', value: 'facebook_ads' }, { field: 'score', op: 'gte', value: 50 }])).toBe(true);
    expect(matchAll(rec, [{ field: 'source', op: 'eq', value: 'facebook_ads' }, { field: 'score', op: 'gte', value: 90 }])).toBe(false);
  });
});

describe('time of day after a day expression (D-38)', () => {
  const clock = { now: () => new Date('2026-12-17T10:00:00+05:30'), timeZone: 'Asia/Kolkata' };
  it('resolves "@<day> HH:MM" to that local wall-clock time', async () => {
    const { isSymbolicDate, resolveSymbolicDate } = await import('./dates.ts');
    expect(resolveSymbolicDate('@tomorrow 15:00', clock)).toBe('2026-12-18T15:00:00.000+05:30');
    expect(resolveSymbolicDate('@today+7d 09:30', clock)).toBe('2026-12-24T09:30:00.000+05:30');
    expect(resolveSymbolicDate('@nextWeek.start 9:05', clock)).toBe('2026-12-21T09:05:00.000+05:30');
    expect(isSymbolicDate('@now 15:00')).toBe(false); // not a calendar day
    expect(isSymbolicDate('@tomorrow 25:00')).toBe(false);
    expect(isSymbolicDate('@tomorrow 15:00 Asia/Kolkata')).toBe(false);
  });
  it('is DST-correct: the offset is looked up for that instant, not the day', async () => {
    const { resolveSymbolicDate } = await import('./dates.ts');
    const ny = { now: () => new Date('2026-03-07T12:00:00-05:00'), timeZone: 'America/New_York' };
    expect(resolveSymbolicDate('@tomorrow 15:00', ny)).toBe('2026-03-08T15:00:00.000-04:00'); // DST began at 02:00 that day
  });
});
