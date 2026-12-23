/** Date-times written without a zone are wall-clock times in the business zone (TF-A). */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ActionDef, Clock, Plan, Registry } from './types.ts';
import { resolveDatesDeep, resolveSymbolicDate, zonedFromLocal } from './dates.ts';
import { resolveArgs } from './plan/refs.ts';
import { validatePlan } from './plan/validate.ts';

const at = (timeZone: string): Clock => ({ now: () => new Date('2026-12-17T10:00:00Z'), timeZone });
const india = at('Asia/Kolkata');
const newYork = at('America/New_York');

describe('zone-less date-times', () => {
  it('get the business zone offset, in every accepted format', () => {
    expect(resolveDatesDeep(['2027-01-05 10:00', '2027-01-15T23:59:00', '2026-12-25T00:00:00', '2027-01-05T10:00:30.25'], india)).toEqual([
      '2027-01-05T10:00:00.000+05:30', '2027-01-15T23:59:00.000+05:30', '2026-12-25T00:00:00.000+05:30', '2027-01-05T10:00:30.250+05:30',
    ]);
  });
  it('are resolved in plan args too', () => {
    const out = resolveArgs({ startAt: '2027-01-05 10:00', list: [{ dueAt: '2027-01-05T10:00' }] }, { steps: {} }, india);
    expect(out).toEqual({ startAt: '2027-01-05T10:00:00.000+05:30', list: [{ dueAt: '2027-01-05T10:00:00.000+05:30' }] });
  });
  it('use the offset in force on that date (DST)', () => {
    const tz = newYork.timeZone;
    expect(zonedFromLocal('2027-01-05 10:00', tz)).toBe('2027-01-05T10:00:00.000-05:00');
    expect(zonedFromLocal('2027-07-05 10:00', tz)).toBe('2027-07-05T10:00:00.000-04:00');
    // either side of the spring change (14 March 2027, 02:00); a skipped time moves forward
    expect(zonedFromLocal('2027-03-14 01:30', tz)).toBe('2027-03-14T01:30:00.000-05:00');
    expect(zonedFromLocal('2027-03-14 02:30', tz)).toBe('2027-03-14T03:30:00.000-04:00');
    expect(zonedFromLocal('2027-03-14 03:30', tz)).toBe('2027-03-14T03:30:00.000-04:00');
    // the repeated hour in autumn takes its first occurrence
    expect(zonedFromLocal('2027-11-07 01:30', tz)).toBe('2027-11-07T01:30:00.000-04:00');
    expect(resolveSymbolicDate('@today 15:00', newYork)).toBe('2026-12-17T15:00:00.000-05:00');
  });
  it('leave every other string unchanged', () => {
    const same = ['2027-01-05', '2027-01-05T10:00:00Z', '2027-01-05T10:00:00+05:30', '2027-01-05T10:00-0500', '2027-02-30 10:00',
      '2027-01-05 24:00', '10:00', 'Call on 2027-01-05 10:00', '2027-01-05 10:00 IST', '@acme'];
    expect(resolveDatesDeep(same, india)).toEqual(same);
  });
  it('pass validation', () => {
    const def = { id: 'M01.A01', entity: 'things', input: z.object({ startAt: z.iso.datetime({ offset: true }) }), output: z.unknown() } as unknown as ActionDef;
    const registry: Registry = { modules: () => [], action: () => def, actions: () => [def], entityCard: () => undefined };
    const plan = { intent: 'x', steps: [{ id: 's1', action: 'M01.A01', args: { startAt: '2027-01-05 10:00' }, label: 'x' }] } as Plan;
    expect(validatePlan(plan, registry).errors).toEqual([]);
  });
});
