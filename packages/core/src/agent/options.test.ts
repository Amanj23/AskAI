/** Clarification options and questions: built from candidate rows and the entity card. */
import { describe, expect, it } from 'vitest';
import type { EntityCard } from '../types.ts';
import { clarifyOptions, clarifyQuestion, type OptionContext } from './options.ts';

const card: EntityCard = {
  entity: 'things', sample: {}, display: ['label', 'amountMinor', 'interval'], moneyFields: ['amountMinor'],
  fields: ['id', 'createdAt', 'label', 'amountMinor', 'currency', 'interval', 'ownerId', 'trialDays', 'startAt'].map((name) => ({ name, type: 'string' })),
};
const ctx: OptionContext = { timeZone: 'Asia/Kolkata', refLabel: (_f, id) => ({ usr_1: 'Priya', usr_2: 'Sam' })[id] };
const price = (id: string, extra: Record<string, unknown> = {}): Record<string, unknown> =>
  ({ id, label: 'Pro', amountMinor: 120000, currency: 'usd', interval: 'one_time', ownerId: 'usr_1', ...extra });

describe('clarifyOptions', () => {
  it('shows the display fields, with money from minor units', () => {
    expect(clarifyOptions([price('prc_1'), price('prc_2', { amountMinor: 500, interval: 'month' })], card, ctx))
      .toEqual(['Pro · $1,200.00 · one time', 'Pro · $5.00 · month']);
  });

  it('tells records with the same display fields apart by a field that differs', () => {
    expect(clarifyOptions([price('prc_1'), price('prc_2', { ownerId: 'usr_2' })], card, ctx))
      .toEqual(['Pro · $1,200.00 · one time · owner: Priya', 'Pro · $1,200.00 · one time · owner: Sam']);
  });

  it('keeps adding differing fields to tied options, and ends with the id when nothing differs', () => {
    const rows = [
      price('prc_1', { trialDays: 7, createdAt: '2026-01-01T00:00:00Z' }),
      price('prc_2', { trialDays: 7, createdAt: '2026-02-01T00:00:00Z' }),
      price('prc_3', { trialDays: 14, ownerId: 'usr_2', createdAt: '2026-01-01T00:00:00Z' }),
    ];
    const out = clarifyOptions(rows, card, ctx);
    expect(new Set(out).size).toBe(3);
    expect(out[0]).toContain('created: 2026-01-01');
    expect(out[2]).not.toContain('created');
    expect(clarifyOptions([price('prc_1'), price('prc_2')], card, ctx).map((o) => o.split(' · ').at(-1))).toEqual(['id: prc_1', 'id: prc_2']);
  });

  it('writes local dates, with the time only when the date alone does not tell two apart', () => {
    const at = (id: string, startAt: string) => price(id, { startAt });
    const dated: EntityCard = { ...card, display: ['label', 'startAt'] };
    expect(clarifyOptions([at('a_1', '2026-12-01T20:00:00Z'), at('a_2', '2026-12-05T04:00:00Z')], dated, ctx).map((o) => o.split(' · ')[1]))
      .toEqual(['start: 2026-12-02', 'start: 2026-12-05']);
    expect(clarifyOptions([at('a_1', '2026-12-01T04:00:00Z'), at('a_2', '2026-12-01T05:00:00Z')], dated, ctx).map((o) => o.split(' · ')[1]))
      .toEqual(['start: 2026-12-01 09:30', 'start: 2026-12-01 10:30']);
  });

  it('never shows an id in place of display fields, even when a reference has no name', () => {
    const out = clarifyOptions([price('prc_1', { ownerId: 'usr_9' }), price('prc_2', { amountMinor: 1 })], card, ctx);
    for (const o of out) expect(o).not.toMatch(/(usr|prc)_/);
  });

  it('falls back to readable text fields without card metadata', () => {
    expect(clarifyOptions([{ id: 'con_1', name: 'Ana', email: 'a@x.io' }], undefined, ctx)).toEqual(['Ana · a@x.io']);
  });
});

describe('clarifyQuestion', () => {
  it('asks for another detail when nothing matched', () => {
    expect(clarifyQuestion('Find the price', 0, 0, card))
      .toBe('I couldn\'t find anything for "Find the price". Can you give another detail, such as label, amount or interval?');
  });
  it('says how many matched and how many are listed', () => {
    expect(clarifyQuestion('Find the price', 23, 8, card)).toContain('matched 23 records; the list shows the first 8.');
    expect(clarifyQuestion('Find the price', 5, 5, card)).toBe('"Find the price" matched 5 records. Which one did you mean?');
  });
});
