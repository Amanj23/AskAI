import { describe, expect, it } from 'vitest';
import type { AgentEvent, StepResult, TraceSpan } from '@askai/core';
import { footer, formatEvent, isUseful, promptAfter, promptText, toInput } from './cli-format.ts';

const step = (o: Partial<StepResult>): AgentEvent => ({ kind: 'step', turnId: 't1', label: 'Find leads', result: { stepId: 's1', status: 'done', attempts: 1, ms: 1, ...o } });
const card: AgentEvent = {
  kind: 'plan', turnId: 't1', planId: 'p-t1', needsConfirmation: true,
  plan: { intent: 'tidy up', steps: [{ id: 's1', action: 'M01.A01', args: {}, label: 'Find leads' }, { id: 's2', action: 'M01.A02', args: {}, label: 'Archive them' }] },
  confirmation: { planId: 'p-t1', reasons: [], preview: [{ stepId: 's2', label: 'Archive them', count: 5, examples: [{ id: 'led_1', name: 'Ana' }] }] },
};

describe('formatEvent', () => {
  it('prints the plan as a numbered checklist with the confirmation preview', () => {
    expect(formatEvent(card)).toEqual(['Plan: tidy up', '  1. Find leads', '  2. Archive them', 'Will change 5 for "Archive them"', '    led_1 · Ana']);
  });

  it('marks step results with a tick, cross or dash and a count', () => {
    const handle = { stepId: 's1', kind: 'list' as const, count: 4, ids: [], preview: [], data: null };
    const error = { code: 'NOT_FOUND' as const, message: 'no such lead', retryable: false };
    expect(formatEvent(step({ handle }))).toEqual(['  ✓ Find leads · 4']);
    expect(formatEvent(step({ status: 'failed', error }))).toEqual(['  ✗ Find leads · no such lead']);
    expect(formatEvent(step({ items: [{ key: 'a', status: 'done' }, { key: 'b', status: 'failed', error }] }))).toEqual(['  ✗ Find leads · 1/2 · no such lead']);
    expect(formatEvent(step({ status: 'skipped', skippedBecause: 'depends on s0 (failed)' }))).toEqual(['  - Find leads · skipped: depends on s0 (failed)']);
  });

  it('numbers clarify options and stays quiet on triage and trace', () => {
    expect(formatEvent({ kind: 'clarify', turnId: 't1', question: 'Which Ana?', options: ['Ana Ray', 'Ana Stone'] })).toEqual(['Which Ana?', '  1. Ana Ray', '  2. Ana Stone']);
    expect(formatEvent({ kind: 'triage', turnId: 't1', route: 'direct', ms: 1 })).toEqual([]);
    expect(formatEvent({ kind: 'final', turnId: 't1', message: 'Done.', summary: { done: 1, failed: 0, skipped: 0, pending: 0 } })).toEqual(['Done.']);
  });
});

describe('typed input', () => {
  const confirm = promptAfter(undefined, card);
  const clarify = promptAfter(undefined, { kind: 'clarify', turnId: 't1', question: 'Which?', options: ['Ana Ray', 'Ana Stone'] });

  it('confirms only on an explicit yes, and sends other replies as text', () => {
    expect(promptText(confirm)).toBe('Confirm? [y/N] ');
    expect(toInput(' Y ', confirm)).toEqual({ confirm: { planId: 'p-t1', decision: 'yes' } });
    for (const line of ['', 'n', 'no']) expect(toInput(line, confirm)).toEqual({ confirm: { planId: 'p-t1', decision: 'no' } });
    expect(toInput('only the first two', confirm)).toEqual({ text: 'only the first two' });
  });

  it('turns an option number into the option text', () => {
    expect(toInput('2', clarify)).toEqual({ text: 'Ana Stone' });
    expect(toInput('7', clarify)).toEqual({ text: '7' });
    expect(toInput('2', undefined)).toEqual({ text: '2' });
    expect(toInput('  ', undefined)).toBeUndefined();
  });
});

describe('footer', () => {
  it('totals the model spans', () => {
    const span: TraceSpan = { traceId: 't1', spanId: 't1.1', name: 'llm.triage', kind: 'llm', startMs: 0, durationMs: 1, inputTokens: 100, cacheReadTokens: 50, outputTokens: 20, costUsd: 0.001 };
    expect(footer([span, { ...span, kind: 'tool' }, span], 12.4, 30)).toBe('model calls 2 · tokens 300 in / 40 out · cost $0.00200 · TTFUR 12 ms · total 30 ms');
    expect(footer([], undefined, 5)).toContain('TTFUR - ');
    expect(isUseful(card)).toBe(true);
    expect(isUseful(step({}))).toBe(false);
  });
});
