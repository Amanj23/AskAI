import { describe, expect, it } from 'vitest';
import type { AgentEvent, StepResult } from '@askai/core';
import { createMockApi } from '../mock.ts';
import { stepState, totals, withStepNumbers } from '../format.ts';
import {
  awaitingConfirmation,
  canRetry,
  initialState,
  reduce,
  type ChatAction,
  type ChatState,
} from './chat.ts';

const run = (actions: ChatAction[], from: ChatState = initialState()): ChatState =>
  actions.reduce(reduce, from);
const send = (text: string, at = 0): ChatAction => ({ type: 'send', text, at });
const ev = (turnId: number, event: AgentEvent, at = 100): ChatAction => ({
  type: 'event',
  turnId,
  event,
  at,
});

const planEvent = (needsConfirmation: boolean, planId = 'p1'): AgentEvent => ({
  kind: 'plan',
  turnId: 't',
  planId,
  needsConfirmation,
  plan: {
    intent: 'Do it',
    steps: [{ id: 's1', action: 'M01.A01', args: {}, label: 'Step one' }],
  },
  ...(needsConfirmation ? { confirmation: { planId, reasons: [], preview: [] } } : {}),
});
const stepEvent = (status: StepResult['status']): AgentEvent => ({
  kind: 'step',
  turnId: 't',
  label: 'Step one',
  result: { stepId: 's1', status, attempts: 1, ms: 1 },
});
const finalEvent: AgentEvent = {
  kind: 'final',
  turnId: 't',
  message: 'ok',
  summary: { done: 1, failed: 0, skipped: 0, pending: 0 },
};

describe('chat reducer', () => {
  it('updates step status and measures time to the first useful event only', () => {
    const s = run([
      send('a', 10),
      ev(1, { kind: 'triage', turnId: 't', route: 'direct', ms: 1 }, 20),
      ev(1, planEvent(false), 60),
      ev(1, stepEvent('running'), 70),
      ev(1, stepEvent('done'), 80),
      ev(1, finalEvent, 90),
      { type: 'end', turnId: 1, ms: 85 },
    ]);
    const t = s.turns[0]!;
    expect(t.ttfurMs).toBe(50);
    expect(t.totalMs).toBe(85);
    expect(t.running).toBe(false);
    expect(stepState(t.plan!.steps[0]!.result)).toBe('done');
  });

  it('runs a confirmation on the same card and keeps the original timings', () => {
    const waiting = run([
      send('a'),
      ev(1, planEvent(true), 40),
      { type: 'end', turnId: 1, ms: 45 },
    ]);
    expect(awaitingConfirmation(waiting.turns[0]!)).toBe(true);
    const s = run(
      [
        { type: 'confirm', turnId: 1, decision: 'yes', at: 1000 },
        ev(1, stepEvent('done'), 1200),
        ev(1, finalEvent, 1300),
        { type: 'end', turnId: 1, ms: 300 },
      ],
      waiting,
    );
    expect(s.turns).toHaveLength(1);
    expect(s.turns[0]).toMatchObject({ ttfurMs: 40, totalMs: 45, confirmMs: 300 });
    expect(s.turns[0]!.plan!.decision).toBe('confirmed');
  });

  it('applies the steps of a typed yes to the pending card', () => {
    const s = run([
      send('a'),
      ev(1, planEvent(true)),
      { type: 'end', turnId: 1, ms: 1 },
      send('yes'),
      ev(2, stepEvent('done')),
    ]);
    expect(s.turns[0]!.plan!.decision).toBe('confirmed');
    expect(stepState(s.turns[0]!.plan!.steps[0]!.result)).toBe('done');
    expect(s.turns[1]!.plan).toBeUndefined();
  });

  it('closes the pending card on a typed no, and replaces it on an edit', () => {
    const base = run([send('a'), ev(1, planEvent(true)), { type: 'end', turnId: 1, ms: 1 }]);
    const no = run(
      [
        send('no'),
        ev(2, { kind: 'triage', turnId: 't', route: 'confirm_reply', ms: 1 }),
        ev(2, finalEvent),
      ],
      base,
    );
    expect(no.turns[0]!.plan!.decision).toBe('cancelled');
    const edit = run([send('only two'), ev(2, planEvent(true, 'p2'))], base);
    expect(edit.turns[0]!.plan!.decision).toBe('superseded');
    expect(awaitingConfirmation(edit.turns[1]!)).toBe(true);
  });

  it('offers retry only when no step has run', () => {
    const early = run([send('a'), { type: 'fail', turnId: 1, message: 'offline' }]);
    expect(canRetry(early.turns[0]!)).toBe(true);
    const again = reduce(early, { type: 'retry', turnId: 1, at: 5 });
    expect(again.turns[0]).toMatchObject({ running: true, errors: [], startedAt: 5 });

    const late = run([
      send('a'),
      ev(1, planEvent(false)),
      ev(1, stepEvent('done')),
      { type: 'fail', turnId: 1, message: 'cut off' },
    ]);
    expect(canRetry(late.turns[0]!)).toBe(false);
  });

  it('reduces the whole demo bulk flow, including model calls and cost', async () => {
    const api = createMockApi({ scenario: 'bulk', speed: 0 });
    let s = run([send('anything')]);
    const feed = (e: AgentEvent): void => {
      s = reduce(s, ev(1, e));
    };
    await api.turn('m', { text: 'anything' }, feed);
    const planId = s.turns[0]!.plan!.planId;
    s = reduce(s, { type: 'confirm', turnId: 1, decision: 'yes', at: 1 });
    await api.turn('m', { confirm: { planId, decision: 'yes' } }, feed);
    const t = s.turns[0]!;
    expect(t.plan!.steps.map((x) => stepState(x.result))).toEqual(['done', 'done', 'done']);
    expect(totals(t.spans).calls).toBe(3);
    expect(totals(t.spans).costUsd).toBeCloseTo(0.0211);
  });
});

describe('withStepNumbers', () => {
  it('names steps by their position on the card', () => {
    expect(withStepNumbers('depends on s7 (failed)', ['s1', 's7'])).toBe(
      'depends on step 2 (failed)',
    );
    expect(withStepNumbers('branch not taken', ['s1'])).toBe('branch not taken');
  });
});
