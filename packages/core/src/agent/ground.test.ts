import { describe, expect, it } from 'vitest';
import { ungroundedNumbers } from './ground.ts';

const results = '- Overdue invoices: status done, count 14, preview [{"id":"inv_0003","number":"INV-1035","balanceMinor":125000,"daysOverdue":22}]\n- Send reminders: status done, count 9, 5 items failed: contact unsubscribed';

describe('ungroundedNumbers', () => {
  it('accepts counts, amounts in major units of minor-unit values, and numbers from the request', () => {
    expect(ungroundedNumbers('Sent 9 reminders for 14 overdue invoices; 5 failed. The largest is 1,250 (22 days late).', [results])).toEqual([]);
    expect(ungroundedNumbers('Tagged 30 contacts as VIP', ['tag the top 30 contacts', 'count 30'])).toEqual([]);
  });

  it('accepts a sum or difference of two source numbers (D-42)', () => {
    expect(ungroundedNumbers('Found 5 members; 3 are shown, the remaining 2 are not.', ['count 5, preview of 3'])).toEqual([]);
    expect(ungroundedNumbers('8 in total', ['5 done', '3 failed'])).toEqual([]);
  });

  it('flags numbers that appear nowhere in the inputs', () => {
    expect(ungroundedNumbers('Sent 12 reminders.', [results])).toEqual([12]);
    expect(ungroundedNumbers('Collected 3.5 thousand from 2 customers', [results])).toEqual([3.5, 2]);
  });

  it('ignores ids, ISO dates, written dates and clock times', () => {
    expect(ungroundedNumbers('INV-1035 and led_0016 are due 2026-12-21 (Dec 21, or 21st December) at 10:00.', [''])).toEqual([]);
    expect(ungroundedNumbers('33 leads between Dec 5 and Dec 17, 2026; 4 in 21 December 2026; none in January 2027.', ['count 33, 4'])).toEqual([]);
    expect(ungroundedNumbers('In 2026 we found 33 leads.', ['count 33'])).toEqual([2026]); // a year on its own is still a number
    expect(ungroundedNumbers('Due Dec 17, 1250 invoices.', ['count 3'])).toEqual([1250]); // only 19xx/20xx is read as a year
  });
});
