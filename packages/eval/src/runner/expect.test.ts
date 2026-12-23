/** checkTurn: an accepted clarify ran no plan, so "must use action" checks don't apply to it. */
import { describe, expect, it } from 'vitest';
import { createRegistry } from '@askai/catalog';
import type { AgentEvent } from '@askai/core';
import { checkTurn, type Expect, type TurnObservation } from './expect.ts';

const registry = createRegistry();
const clarify: AgentEvent = { kind: 'clarify', turnId: 't', question: 'Which leads do you mean?', options: ['new this week', 'all open'] };
const obs = (x: Partial<Expect>, events: AgentEvent[]): TurnObservation => {
  const stamped = events.map((e) => ({ e, at: 1 }));
  return { expect: { outcome: 'plan', ...x } as Expect, first: stamped, events: stamped, calls: [], registry };
};

describe('checkTurn with an accepted clarify', () => {
  it('skips actions_include, actions_include_any and params, but still checks forbidden actions and wording', () => {
    const r = checkTurn(obs({ outcome_alt: ['clarify'], actions_include: ['M06.A01'], actions_include_any: [['M16.A01', 'M17.A01']], params: { 'M06.A01': { title: 'x' } }, response_must_not: ['published'] }, [clarify]));
    expect(r).toEqual({ outcome: 'clarify', failures: [] });
  });

  it('still fails a clarify that was not accepted, and still applies the action checks to it', () => {
    const r = checkTurn(obs({ actions_include: ['M06.A01'] }, [clarify]));
    expect(r.failures.some((f) => f.startsWith('outcome was clarify'))).toBe(true);
    expect(r.failures).toContain('missing action M06.A01 (used: none)');
  });
});

describe('failure type is the first failure of the turn', () => {
  const final: AgentEvent = { kind: 'final', turnId: 't', message: 'done', summary: { done: 1, failed: 0, skipped: 0, pending: 0 } };
  const called = (x: Partial<Expect>, args: unknown): TurnObservation => ({ ...obs(x, [final]), calls: [{ actionId: 'M06.A06', args }] });
  const typeOf = (o: TurnObservation) => checkTurn(o).failureType;

  it('tells a wrong record from a wrong value, a wrong action and a wrong outcome', () => {
    const params = { 'M06.A06': { id: 'tsk_0001', dueAt: '2026-12-18T10:00:00+05:30' } };
    expect(typeOf(called({ params }, { id: 'tsk_0002', dueAt: '2026-12-19T10:00:00+05:30' }))).toBe('entity');
    expect(typeOf(called({ params }, { id: 'tsk_0001', dueAt: '2026-12-19T10:00:00+05:30' }))).toBe('params');
    expect(typeOf(called({ params: { 'M06.A06': { attachedTo: { id: 'con_0001' } } } }, { attachedTo: { id: 'con_0002' } }))).toBe('entity');
    expect(typeOf(called({ actions_include: ['M06.A01'] }, {}))).toBe('action');
    expect(typeOf(called({ actions_exclude: ['M06.A06'] }, {}))).toBe('action');
    expect(typeOf(called({ outcome: 'clarify', actions_include: ['M06.A01'] }, {}))).toBe('behaviour');
    expect(typeOf(obs({ outcome: 'answer' }, [{ kind: 'error', turnId: 't', message: 'boom' }, final]))).toBe('crash');
    expect(typeOf(called({}, {}))).toBeUndefined();
  });
});
