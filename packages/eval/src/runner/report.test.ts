/** D-49: the report says what each scenario asked, what it checks, and where a failing run failed, in plain words. */
import { describe, expect, it } from 'vitest';
import { createSeededStore } from '@askai/store';
import { checkAssertions } from '../scenarios/assertions.ts';
import { summarize } from './metrics.ts';
import { markdown, type ReportMeta } from './report.ts';
import type { ScenarioRun } from './run.ts';

const req = { turn: 1, kind: 'message' as const, ttfurMs: 1500, timeToPlanMs: 1400, e2eMs: 2400, confirmMs: null, path: 'fast' as const, llmCalls: 1, inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.001 };
const run = (id: string, n: number, passed: boolean, failures: string[] = []): ScenarioRun => ({
  id, category: 'direct', run: n, passed, failures, requests: [req], request: ['Push the contract review task to Monday'], checks: 'Clarify which task, then move its due date.',
});
const meta: ReportMeta = { set: 'dev', system: 'b1', runs: 2, models: { fast: 'h', strong: 's' }, llmMode: 'replay', embeddings: 'none', commit: 'abc', targets: 'ok', createdAt: 't' };

describe('report: scenarios table and failure context', () => {
  it('lists every scenario with its request, a mark per run and the path; failures carry request, checks and where', () => {
    const runs = [run('dev-a', 1, true), run('dev-a', 2, false, ['assertion 1: tasks where id = tsk_0055: expected exactly 1, found 0', 'turn 2: outcome was clarify, expected plan'])];
    const md = markdown(meta, summarize(runs), runs);
    expect(md).toContain('## Scenarios');
    expect(md).toContain('| dev-a | direct | Push the contract review task to Monday | ✓ ✗ | fast |');
    expect(md).toContain('### dev-a (run 2)');
    expect(md).toContain('- **Request:** Push the contract review task to Monday');
    expect(md).toContain('- **Checks:** Clarify which task, then move its due date.');
    expect(md).toContain('- ✗ end state, assertion 1: tasks where id = tsk_0055: expected exactly 1, found 0');
    expect(md).toContain('- ✗ turn 2: outcome was clarify, expected plan');
  });
});

describe('assertion failures read as sentences', () => {
  const store = createSeededStore();
  const base = { hash: store.hash(), outbox: store.outbox.count() };
  it('count, each, record and outbox', () => {
    const [count, each, record, outbox] = checkAssertions([
      { collection: 'tasks', where: [{ field: 'id', op: 'eq', value: 'tsk_0055' }, { field: 'status', op: 'eq', value: 'done' }], count: { eq: 1 } },
      { collection: 'tasks', ids: ['tsk_0055'], each: [{ field: 'status', op: 'eq', value: 'done' }] },
      { collection: 'tasks', id: 'tsk_0055', matches: { status: 'done' } },
      { outbox: { delta: { eq: 1 } } },
    ] as never, store, base);
    expect(count!.detail).toBe('tasks where id = tsk_0055, status = done: expected exactly 1, found 0');
    expect(each!.detail).toBe("every tasks tsk_0055 should have status = done: 1 of 1 don't (tsk_0055)");
    expect(record!.detail).toBe('tasks tsk_0055 should have {"status":"done"}: has {"status":"open"}');
    expect(outbox!.detail).toBe('messages sent (outbox): expected exactly 1, got 0');
  });
});

describe('report: failure types', () => {
  it('labels failed rows and counts runs by type', () => {
    const runs: ScenarioRun[] = [{ ...run('dev-a', 1, false, ['x']), failureType: 'entity' }, { ...run('dev-b', 1, false, ['y']), failureType: 'state' }, run('dev-c', 1, true)];
    const md = markdown(meta, summarize(runs), runs);
    expect(summarize(runs).failureTypes).toEqual({ entity: 1, state: 1 });
    expect(md).toContain('Failed runs by first failure type: entity 1, state 1.');
    expect(md).toContain('| ✗ | fast | entity |');
    expect(md).toContain('| ✓ | fast | - |');
  });
});

describe('report: by tag', () => {
  it('groups runs under each of their tags, and leaves the section out when nothing is tagged', () => {
    const runs: ScenarioRun[] = [{ ...run('dev-a', 1, true), tags: ['safety', 'unseen'] }, { ...run('dev-b', 1, false), tags: ['unseen'] }];
    const s = summarize(runs);
    expect([s.byTag.safety?.runs, s.byTag.unseen?.runs, s.byTag.unseen?.passed]).toEqual([1, 2, 1]);
    expect(markdown(meta, s, runs)).toContain('## By tag');
    expect(markdown(meta, s, runs)).toContain('| unseen | 2 | 50.0% |');
    expect(markdown(meta, summarize([run('dev-c', 1, true)]), [run('dev-c', 1, true)])).not.toContain('## By tag');
  });
});
