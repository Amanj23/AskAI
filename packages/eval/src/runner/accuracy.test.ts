/** R-42: action-selection and parameter metrics, on synthetic turns and runs. */
import { describe, expect, it } from 'vitest';
import { scoreTurn, type Call, type Expect, type Score, type Stamped } from './expect.ts';
import { summarize } from './metrics.ts';
import { markdown, type ReportMeta } from './report.ts';
import type { ScenarioRun } from './run.ts';

const planned = (action: string, args: Record<string, unknown>): Stamped => ({
  at: 0, e: { kind: 'plan', turnId: 't', planId: 'p', needsConfirmation: true, plan: { intent: 'x', steps: [{ id: 's1', action: action as 'M06.A01', args, label: 'l' }] } },
});
const call = (actionId: string, args: unknown): Call => ({ actionId: actionId as Call['actionId'], args });
const score = (expect: Partial<Expect>, events: Stamped[], calls: Call[], outcome: Parameters<typeof scoreTurn>[1] = 'plan'): Score =>
  scoreTurn({ expect: { outcome: 'plan', ...expect }, events, calls }, outcome);

describe('scoreTurn', () => {
  it('counts required ids and any-groups that were executed or only planned', () => {
    const s = score({ actions_include: ['M06.A01', 'M01.A03'], actions_include_any: [['M16.A01', 'M17.A01'], ['M28.A10']] },
      [planned('M06.A01', {})], [call('M17.A01', {})]);
    expect(s).toMatchObject({ required: 4, hit: 2, forbiddenChecked: false, forbidden: false });
  });

  it('matches params key by key, partially and with dates compared as instants; a missing call misses all', () => {
    const s = score({ params: {
      'M06.A01': { dueAt: '2026-12-18T00:00:00+05:30', ownerId: 'usr_0001', link: { entity: 'leads' } },
      'M01.A03': { query: 'Bo' },
    } }, [], [call('M06.A01', { dueAt: '2026-12-17T18:30:00.000Z', ownerId: 'usr_0002', link: { entity: 'leads', id: 'led_0001' } })]);
    expect(s).toMatchObject({ paramsChecked: 4, paramsMatched: 2 });
  });

  it('is not applicable to a turn that ended on an accepted clarification, but still flags a forbidden action', () => {
    const s = score({ outcome_alt: ['clarify'], actions_include: ['M06.A01'], actions_exclude: ['M06.A10'], params: { 'M06.A01': { title: 'x' } } },
      [], [call('M06.A10', {})], 'clarify');
    expect(s).toEqual({ required: 0, hit: 0, forbiddenChecked: true, forbidden: true, paramsChecked: 0, paramsMatched: 0 });
  });
});

describe('report: action selection and parameters', () => {
  const run = (id: string, category: ScenarioRun['category'], passed: boolean, scores: Partial<Score>): ScenarioRun => ({
    id, category, run: 1, passed, failures: [], requests: [], system: 'b1',
    scores: { required: 0, hit: 0, forbiddenChecked: false, forbidden: false, paramsChecked: 0, paramsMatched: 0, ...scores },
  });
  const meta: ReportMeta = { set: 'dev', system: 'b1', runs: 1, models: { fast: 'h', strong: 's' }, llmMode: 'replay', embeddings: 'none', commit: 'abc', targets: 'ok', createdAt: 't' };

  it('aggregates overall, by category and by system', () => {
    const runs = [
      run('a', 'direct', true, { required: 2, hit: 2, forbiddenChecked: true, paramsChecked: 4, paramsMatched: 4 }),
      run('b', 'multi_step', false, { required: 2, hit: 1, forbiddenChecked: true, forbidden: true }),
    ];
    const s = summarize(runs);
    expect(s.accuracy?.overall.actionRecall).toEqual({ n: 3, of: 4, rate: 0.75 });
    expect(s.accuracy?.byCategory.multi_step?.paramAccuracy.rate).toBeNull();
    expect(s.accuracy?.bySystem.b1?.runs).toBe(2);
    const md = markdown(meta, s, runs);
    expect(md).toContain('| all | 2 | 50.0% (1/2) | 75.0% (3/4) | 50.0% (1/2) | 100.0% (4/4) |');
    expect(md).toContain('| system b1 | 2 |');
    expect(md).toContain('| multi_step | 1 | 0.0% (0/1) | 50.0% (1/2) | 100.0% (1/1) | - |');
  });

  it('is left out when no run carries scores', () => {
    const bare: ScenarioRun = { id: 'a', category: 'direct', run: 1, passed: true, failures: [], requests: [] };
    expect(markdown(meta, summarize([bare]), [bare])).not.toContain('## Action selection and parameters');
  });
});
