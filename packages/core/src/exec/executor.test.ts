/**
 * Executor contract tests (C3.4), written first by the lead. Design: docs/DESIGN.md §4.2, DECISIONS D-15.
 * Uses a fake registry and in-memory state, so no store or catalog is involved: core must stay module-agnostic.
 */
import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { ActionError, type ActionDef, type ActionKind, type Clock, type Plan, type Registry, type RiskLevel, type StepResult } from '../types.ts';
import { carryOver, execute, type ExecuteOptions, type ChangeRecorder } from './executor.ts';

const clock: Clock = { now: () => new Date('2026-12-17T10:00:00+05:30'), timeZone: 'Asia/Kolkata' };

/* ---------- a tiny fake world: leads, users, tasks ---------- */
interface World { tasks: { id: string; title: string; ownerId?: string; key?: string; status: string }[]; calls: string[]; created: string[] }
function makeWorld(): World { return { tasks: [], calls: [], created: [] }; }

type Handler = (input: Record<string, unknown>, ctx: { idempotencyKey?: string }) => unknown;
function def(id: `M${number}.A${number}`, opts: { kind?: ActionKind; risk?: RiskLevel; idempotent?: boolean; input?: z.ZodType; handler: Handler }): ActionDef {
  return {
    id, moduleId: id.split('.')[0] as `M${number}`, key: id, name: id, description: id, synonyms: [], entity: 'x',
    kind: opts.kind ?? 'custom', risk: opts.risk ?? 'read', idempotent: opts.idempotent ?? true,
    input: opts.input ?? z.record(z.string(), z.unknown()), output: z.unknown(),
    handler: opts.handler as ActionDef['handler'],
  };
}

const LEADS = [
  { id: 'led_1', contactId: 'con_1', name: 'Ana' },
  { id: 'led_2', contactId: 'con_2', name: 'Bo' },
  { id: 'led_3', contactId: 'con_3', name: 'Cy' },
];

function setup(overrides: Partial<Record<string, Partial<Parameters<typeof def>[1]>>> = {}) {
  const w = makeWorld();
  const base: Record<string, Parameters<typeof def>[1]> = {
    'M03.A03': { handler: () => { w.calls.push('leads'); return { items: LEADS, total: 3 }; } },
    'M11.A02': { handler: () => { w.calls.push('convs'); return { items: [{ id: 'cnv_1', contactId: 'con_2' }], total: 1 }; } },
    'M49.A09': { handler: () => { w.calls.push('workload'); return { items: [{ userId: 'usr_5', available: true }, { userId: 'usr_6', available: true }, { userId: 'usr_7', available: false }], total: 3 }; } },
    'M06.A01': {
      kind: 'create', risk: 'write',
      input: z.object({ title: z.string().min(1), ownerId: z.string().optional() }),
      handler: (i, ctx) => {
        const existing = w.tasks.find((t) => t.key && t.key === ctx.idempotencyKey);
        if (existing) return existing;
        const t = { id: `tsk_${w.tasks.length + 1}`, title: String(i.title), status: 'open', ...(i.ownerId ? { ownerId: String(i.ownerId) } : {}), ...(ctx.idempotencyKey ? { key: ctx.idempotencyKey } : {}) };
        w.tasks.push(t); w.created.push(t.id);
        return t;
      },
    },
    'M03.A05': { kind: 'link', risk: 'write', handler: (i) => { w.calls.push(`assign:${String(i.leadId)}`); return { id: i.leadId, ownerId: i.ownerId }; } },
  };
  const defs = Object.entries({ ...base, ...overrides }).map(([id, o]) => def(id as `M${number}.A${number}`, { ...base[id], ...o } as Parameters<typeof def>[1]));
  const registry: Registry = { modules: () => [], action: (id) => defs.find((d) => d.id === id), actions: () => defs, entityCard: () => undefined };
  const recorder: ChangeRecorder = async (fn) => {
    const before = w.created.length;
    const value = await fn();
    return { value, changes: { created: w.created.slice(before).map((id) => ({ entity: 'tasks', id })), updated: [], deleted: [], external: [] } };
  };
  const events: StepResult[] = [];
  const opts = (extra: Partial<ExecuteOptions> = {}): ExecuteOptions => ({
    registry, clock, turnId: 't1', planId: 'p1',
    makeContext: (idempotencyKey) => ({ store: w, clock, actor: { userId: 'usr_1', name: 'Admin', role: 'admin' }, ...(idempotencyKey ? { idempotencyKey } : {}) }),
    recordChanges: recorder,
    onStep: (r) => events.push(r),
    retry: { max: 2, backoffMs: 0 },
    ...extra,
  });
  return { w, registry, opts, events };
}

const COMPLEX: Plan = {
  intent: 'follow up quiet leads',
  steps: [
    { id: 's1', action: 'M03.A03', args: { createdFrom: '@lastWeek.start' }, label: 'Find last week\'s leads' },
    { id: 's2', action: 'M11.A02', args: { contactIds: '$s1.items[*].contactId' }, label: 'Find replies' },
    { id: 's3', action: 'M49.A09', args: { teamId: 'tem_1' }, label: 'Check team workload' },
    { id: 's4', op: 'exclude', from: '$s1', by: 'contactId', in: ['$s2.items[*].contactId'], label: 'Keep leads without replies' },
    { id: 's5', op: 'filter', from: '$s3', where: [{ field: 'available', op: 'eq', value: true }], label: 'Available reps' },
    { id: 's6', op: 'assign_round_robin', items: '$s4', to: '$s5[*].userId', as: 'ownerId', label: 'Spread across reps' },
    { id: 's7', action: 'M03.A05', forEach: '$s6', args: { leadId: '$item.id', ownerId: '$item.ownerId' }, label: 'Assign leads' },
    { id: 's8', action: 'M06.A01', forEach: '$s6', args: { title: 'Follow up with {{item.name}}', ownerId: '$item.ownerId' }, label: 'Create tasks' },
  ],
};

describe('execute: happy path', () => {
  it('runs the whole plan, wiring results between steps', async () => {
    const { w, opts } = setup();
    const r = await execute(COMPLEX, opts());
    expect(r.status).toBe('done');
    expect(w.tasks.map((t) => [t.title, t.ownerId])).toEqual([['Follow up with Ana', 'usr_5'], ['Follow up with Cy', 'usr_6']]);
    expect(w.calls.filter((c) => c.startsWith('assign:'))).toEqual(['assign:led_1', 'assign:led_3']);
    expect(r.results.s4!.handle!.ids).toEqual(['led_1', 'led_3']);
  });

  it('emits running then done for every step, in plan order within a wave', async () => {
    const { opts, events } = setup();
    await execute(COMPLEX, opts());
    const done = events.filter((e) => e.status === 'done').map((e) => e.stepId);
    expect(done.sort()).toEqual(['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8']);
    for (const id of ['s1', 's8']) expect(events.findIndex((e) => e.stepId === id && e.status === 'running')).toBeLessThan(events.findIndex((e) => e.stepId === id && e.status === 'done'));
  });

  it('runs independent steps of a wave concurrently', async () => {
    const order: string[] = [];
    const slow = (name: string, ms: number) => async () => { order.push(`start:${name}`); await new Promise((res) => setTimeout(res, ms)); order.push(`end:${name}`); return { items: [], total: 0 }; };
    const { opts } = setup({ 'M03.A03': { handler: slow('a', 30) }, 'M49.A09': { handler: slow('b', 5) } });
    await execute({ intent: 'x', steps: [
      { id: 's1', action: 'M03.A03', args: {}, label: 'a' },
      { id: 's2', action: 'M49.A09', args: { teamId: 't' }, label: 'b' },
    ] }, opts());
    expect(order.slice(0, 2)).toEqual(['start:a', 'start:b']); // both started before either finished
  });

  it('writes a ledger entry per write step with idempotency keys', async () => {
    const { opts } = setup();
    const r = await execute(COMPLEX, opts());
    const tasks = r.ledger.find((l) => l.stepId === 's8')!;
    expect(tasks).toMatchObject({ turnId: 't1', actionId: 'M06.A01' });
    expect(tasks.created.map((c) => c.id)).toEqual(['tsk_1', 'tsk_2']);
    expect(tasks.idempotencyKey).toBe('t1:s8');
    expect(r.ledger.find((l) => l.stepId === 's1')).toBeUndefined(); // reads write no ledger entry
  });
});

describe('execute: failures', () => {
  it('invalid resolved input fails the step (VALIDATION, not retried) and skips its dependents only', async () => {
    const { opts, w } = setup();
    const r = await execute({ intent: 'x', steps: [
      { id: 's1', action: 'M06.A01', args: { title: '' }, label: 'bad task' },
      { id: 's2', op: 'limit', from: '$s1', n: 1, label: 'depends on s1' },
      { id: 's3', action: 'M49.A09', args: { teamId: 't' }, label: 'independent' },
    ] }, opts());
    expect(r.results.s1).toMatchObject({ status: 'failed', attempts: 1, error: { code: 'VALIDATION' } });
    expect(r.results.s2).toMatchObject({ status: 'skipped', skippedBecause: expect.stringContaining('s1') });
    expect(r.results.s3!.status).toBe('done');
    expect(r.status).toBe('partial');
    expect(w.tasks).toHaveLength(0);
  });

  it('retries retryable errors on idempotent actions, counting attempts', async () => {
    let n = 0;
    const { opts } = setup({ 'M49.A09': { handler: () => { if (n++ < 2) throw new ActionError('TIMEOUT', 'slow'); return { items: [], total: 0 }; } } });
    const r = await execute({ intent: 'x', steps: [{ id: 's1', action: 'M49.A09', args: { teamId: 't' }, label: 'w' }] }, opts());
    expect(r.results.s1).toMatchObject({ status: 'done', attempts: 3 });
  });

  it('gives up after max retries', async () => {
    const { opts } = setup({ 'M49.A09': { handler: () => { throw new ActionError('RATE_LIMITED', 'busy'); } } });
    const r = await execute({ intent: 'x', steps: [{ id: 's1', action: 'M49.A09', args: { teamId: 't' }, label: 'w' }] }, opts());
    expect(r.results.s1).toMatchObject({ status: 'failed', attempts: 3, error: { code: 'RATE_LIMITED', retryable: true } });
    expect(r.status).toBe('failed');
  });

  it('never retries a non-idempotent action', async () => {
    let n = 0;
    const { opts } = setup({ 'M03.A05': { idempotent: false, handler: () => { n++; throw new ActionError('TIMEOUT', 'x'); } } });
    const r = await execute({ intent: 'x', steps: [{ id: 's1', action: 'M03.A05', args: { leadId: 'led_1', ownerId: 'u' }, label: 'a' }] }, opts());
    expect(n).toBe(1);
    expect(r.results.s1!.attempts).toBe(1);
  });

  it('a retried create with the same idempotency key does not duplicate (timeout after the write)', async () => {
    const w0 = makeWorld();
    let first = true;
    const { opts, w } = setup({ 'M06.A01': { kind: 'create', risk: 'write', handler: (i, ctx) => {
      const ex = w0.tasks.find((t) => t.key === ctx.idempotencyKey); if (ex) return ex;
      const t = { id: `tsk_${w0.tasks.length + 1}`, title: String(i.title), status: 'open', key: ctx.idempotencyKey ?? '' };
      w0.tasks.push(t);
      if (first) { first = false; throw new ActionError('TIMEOUT', 'response lost'); }
      return t;
    } } });
    void w;
    const r = await execute({ intent: 'x', steps: [{ id: 's1', action: 'M06.A01', args: { title: 'Call Ana' }, label: 'task' }] }, opts());
    expect(r.results.s1).toMatchObject({ status: 'done', attempts: 2 });
    expect(w0.tasks).toHaveLength(1);
  });

  it('forEach reports per-item outcomes; partial success keeps the step done and dependents get the successes', async () => {
    const { opts } = setup({ 'M03.A05': { kind: 'link', risk: 'write', handler: (i) => { if (i.leadId === 'led_3') throw new ActionError('GUARD_FAILED', 'owner inactive'); return { id: i.leadId }; } } });
    const r = await execute({ intent: 'x', steps: [
      { id: 's1', action: 'M03.A03', args: {}, label: 'leads' },
      { id: 's2', action: 'M03.A05', forEach: '$s1', args: { leadId: '$item.id', ownerId: 'usr_5' }, label: 'assign' },
      { id: 's3', op: 'limit', from: '$s2', n: 10, label: 'after' },
    ] }, opts());
    const s2 = r.results.s2!;
    expect(s2.status).toBe('done');
    expect(s2.items!.map((x) => [x.key, x.status])).toEqual([['led_1', 'done'], ['led_2', 'done'], ['led_3', 'failed']]);
    expect(s2.items![2]!.error).toMatchObject({ code: 'GUARD_FAILED' });
    expect(r.results.s3!.handle!.ids).toEqual(['led_1', 'led_2']);
    expect(r.status).toBe('partial');
  });

  it('forEach where every item fails marks the step failed', async () => {
    const { opts } = setup({ 'M03.A05': { kind: 'link', risk: 'write', handler: () => { throw new ActionError('GUARD_FAILED', 'no'); } } });
    const r = await execute({ intent: 'x', steps: [
      { id: 's1', action: 'M03.A03', args: {}, label: 'leads' },
      { id: 's2', action: 'M03.A05', forEach: '$s1', args: { leadId: '$item.id', ownerId: 'u' }, label: 'assign' },
    ] }, opts());
    expect(r.results.s2!.status).toBe('failed');
  });

  it('D-15: CONFLICT on patch/link/transition means "already so": done and unchanged; on create it is a failure', async () => {
    const { opts } = setup({
      'M03.A05': { kind: 'link', risk: 'write', handler: () => { throw new ActionError('CONFLICT', 'already the owner'); } },
      'M06.A01': { kind: 'create', risk: 'write', handler: () => { throw new ActionError('CONFLICT', 'duplicate'); } },
    });
    const r = await execute({ intent: 'x', steps: [
      { id: 's1', action: 'M03.A05', args: { leadId: 'led_1', ownerId: 'u' }, label: 'assign' },
      { id: 's2', action: 'M06.A01', args: { title: 'x' }, label: 'create' },
    ] }, opts());
    expect(r.results.s1).toMatchObject({ status: 'done', unchanged: true });
    expect(r.results.s2).toMatchObject({ status: 'failed', error: { code: 'CONFLICT' } });
  });

  it('a transition to the state the record is already in is unchanged, and later steps still run', async () => {
    const { opts, w } = setup({ 'M03.A05': { kind: 'transition', risk: 'write', handler: () => { throw new ActionError('INVALID_TRANSITION', 'already accepted', { from: 'accepted', to: 'accepted' }); } } });
    const r = await execute({ intent: 'x', steps: [
      { id: 's1', action: 'M03.A05', args: { id: 'qte_1' }, label: 'accept' },
      { id: 's2', action: 'M06.A01', args: { title: 'Invoice {{s1.id}}' }, label: 'task' },
    ] }, opts());
    expect(r.results.s1).toMatchObject({ status: 'done', unchanged: true });
    expect(r.status).toBe('done');
    expect(r.ledger.map((l) => l.stepId)).toEqual(['s2']);
    expect(w.tasks.map((t) => t.title)).toEqual(['Invoice qte_1']);
  });

  it('any other forbidden transition still fails', async () => {
    for (const details of [{ from: 'draft', to: 'accepted' }, { from: 'draft' }, undefined]) {
      const { opts } = setup({ 'M03.A05': { kind: 'transition', risk: 'write', handler: () => { throw new ActionError('INVALID_TRANSITION', 'no', details); } } });
      const r = await execute({ intent: 'x', steps: [{ id: 's1', action: 'M03.A05', args: { id: 'qte_1' }, label: 'accept' }] }, opts());
      expect(r.results.s1).toMatchObject({ status: 'failed', error: { code: 'INVALID_TRANSITION' } });
    }
  });

  it('a handler crash (non-ActionError) is reported as INTERNAL, never thrown out of execute', async () => {
    const { opts } = setup({ 'M49.A09': { handler: () => { throw new TypeError('x is undefined'); } } });
    const r = await execute({ intent: 'x', steps: [{ id: 's1', action: 'M49.A09', args: { teamId: 't' }, label: 'w' }] }, opts());
    expect(r.results.s1).toMatchObject({ status: 'failed', error: { code: 'INTERNAL', retryable: false } });
  });

  it('an invalid plan is rejected before anything runs', async () => {
    const { opts, w } = setup();
    const r = await execute({ intent: 'x', steps: [{ id: 's1', action: 'M99.A01', args: {}, label: 'nope' }] }, opts());
    expect(r.status).toBe('invalid');
    expect(r.validationErrors!.map((e) => e.code)).toContain('UNKNOWN_ACTION');
    expect(w.calls).toEqual([]);
  });
});

describe('execute: control flow', () => {
  it('if: the branch not taken is skipped with a reason', async () => {
    const { opts, w } = setup();
    const r = await execute({ intent: 'x', steps: [
      { id: 's1', action: 'M03.A03', args: {}, label: 'leads' },
      { id: 's2', op: 'if', cond: { subject: '$s1.count', field: '', op: 'gt', value: 2 }, then: ['s3'], else: ['s4'], label: 'many?' },
      { id: 's3', action: 'M06.A01', args: { title: 'Many leads' }, dependsOn: ['s2'], label: 'then' },
      { id: 's4', action: 'M06.A01', args: { title: 'Few leads' }, dependsOn: ['s2'], label: 'else' },
    ] }, opts());
    expect(r.results.s3!.status).toBe('done');
    expect(r.results.s4).toMatchObject({ status: 'skipped', skippedBecause: expect.stringMatching(/branch/i) });
    expect(w.tasks.map((t) => t.title)).toEqual(['Many leads']);
    expect(r.status).toBe('done'); // a branch not taken is not a failure
  });

  it('if: after a preview, resuming still skips the branch not taken', async () => {
    const { opts, w } = setup();
    const plan: Plan = { intent: 'x', steps: [
      { id: 's1', action: 'M03.A03', args: {}, label: 'leads' },
      { id: 's2', op: 'if', cond: { subject: '$s1.count', field: '', op: 'gt', value: 2 }, then: ['s3'], else: ['s4'], label: 'many?' },
      { id: 's3', action: 'M06.A01', args: { title: 'Many leads' }, dependsOn: ['s2'], label: 'then' },
      { id: 's4', action: 'M06.A01', args: { title: 'Few leads' }, dependsOn: ['s2'], label: 'else' },
    ] };
    const preview = await execute(plan, opts({ readsOnly: true }));
    const r = await execute(plan, opts({ resume: preview.results }));
    expect(r.results.s4).toMatchObject({ status: 'skipped', skippedBecause: expect.stringMatching(/branch/i) });
    expect(w.tasks.map((t) => t.title)).toEqual(['Many leads']);
  });

  it('replan: still fires when it waits on a branch that was not taken', async () => {
    const { opts, w } = setup();
    const r = await execute({ intent: 'x', steps: [
      { id: 's1', action: 'M03.A03', args: {}, label: 'leads' },
      { id: 's2', op: 'if', cond: { subject: '$s1.count', field: '', op: 'eq', value: 0 }, then: ['s3'], label: 'none?' },
      { id: 's3', action: 'M06.A01', args: { title: 'No leads' }, dependsOn: ['s2'], label: 'then' },
      { id: 's4', op: 'replan', after: ['s3'], reason: 'continue with whichever record exists', label: 'replan' },
    ] }, opts());
    expect(r.results.s3).toMatchObject({ status: 'skipped', skippedBecause: expect.stringMatching(/branch/i) });
    expect(r.status).toBe('needs_replan');
    expect(r.replan).toMatchObject({ after: ['s3'] });
    expect(w.tasks).toHaveLength(0);
  });

  it('replan: stops after the named steps and returns what it has', async () => {
    const { opts, w } = setup();
    const r = await execute({ intent: 'x', steps: [
      { id: 's1', action: 'M03.A03', args: {}, label: 'leads' },
      { id: 's2', op: 'replan', after: ['s1'], reason: 'need to see the leads first', label: 'replan' },
      { id: 's3', action: 'M06.A01', args: { title: 'x' }, dependsOn: ['s2'], label: 'later' },
    ] }, opts());
    expect(r.status).toBe('needs_replan');
    expect(r.replan).toMatchObject({ reason: 'need to see the leads first' });
    expect(r.results.s1!.status).toBe('done');
    expect(r.results.s3!.status).toBe('pending');
    expect(w.tasks).toHaveLength(0);
  });
});

describe('execute: preview then resume (confirmation flow, DESIGN §5)', () => {
  it('readsOnly runs reads and operators, stops before any write, and reports target counts', async () => {
    const { opts, w } = setup();
    const r = await execute(COMPLEX, opts({ readsOnly: true }));
    expect(r.status).toBe('preview');
    expect(['s1', 's2', 's3', 's4', 's5', 's6'].map((id) => r.results[id]!.status)).toEqual(['done', 'done', 'done', 'done', 'done', 'done']);
    expect(r.results.s7!.status).toBe('pending');
    expect(r.results.s8!.status).toBe('pending');
    expect(r.writeTargets).toEqual({ s7: 2, s8: 2 }); // forEach over s6 = 2 quiet leads
    expect(w.tasks).toHaveLength(0);
    expect(w.calls.filter((c) => c.startsWith('assign:'))).toEqual([]);
  });

  it('resume reuses preview results: reads are not repeated, writes run once', async () => {
    const { opts, w } = setup();
    const preview = await execute(COMPLEX, opts({ readsOnly: true }));
    const readsBefore = w.calls.length;
    const r = await execute(COMPLEX, opts({ resume: preview.results }));
    expect(r.status).toBe('done');
    expect(w.calls.slice(readsBefore).filter((c) => !c.startsWith('assign:'))).toEqual([]); // no repeated reads
    expect(w.tasks).toHaveLength(2);
  });
});

describe('execute: lookups that must match exactly one record (expect: "one")', () => {
  const SARAHS = [{ id: 'con_1', firstName: 'Sarah', lastName: 'Lee' }, { id: 'con_2', firstName: 'Sarah', lastName: 'Khan' }];
  const plan: Plan = { intent: 'email Sarah', steps: [
    { id: 's1', action: 'M03.A03', args: { query: 'Sarah' }, expect: 'one', label: 'Find Sarah' },
    { id: 's2', action: 'M06.A01', args: { title: 'Email {{s1.items[0].firstName}}' }, label: 'Task' },
  ] };

  it('several matches stop before anything depends on the lookup, with the matches as options', async () => {
    const { opts, w } = setup({ 'M03.A03': { handler: () => ({ items: SARAHS, total: 2 }) } });
    const r = await execute(plan, opts());
    expect(r.status).toBe('needs_clarification');
    expect(r.clarify).toMatchObject({ stepId: 's1', label: 'Find Sarah', count: 2 });
    expect(r.clarify!.options.map((o) => o.lastName)).toEqual(['Lee', 'Khan']);
    expect(r.results.s2!.status).toBe('pending');
    expect(w.tasks).toHaveLength(0);
  });

  it('no match also asks (count 0) instead of failing silently', async () => {
    const { opts } = setup({ 'M03.A03': { handler: () => ({ items: [], total: 0 }) } });
    const r = await execute(plan, opts());
    expect(r).toMatchObject({ status: 'needs_clarification', clarify: { count: 0, options: [] } });
  });

  it('exactly one match continues normally', async () => {
    const { opts, w } = setup({ 'M03.A03': { handler: () => ({ items: [SARAHS[0]], total: 1 }) } });
    const r = await execute(plan, opts());
    expect(r.status).toBe('done');
    expect(w.tasks.map((t) => t.title)).toEqual(['Email Sarah']);
  });
});

describe('carryOver: which results survive a replan', () => {
  const prev: Plan = { intent: 'x', steps: [
    { id: 's1', action: 'M03.A03', args: { createdFrom: '@today' }, label: 'leads' },
    { id: 's2', op: 'limit', from: '$s1', n: 2, label: 'two' },
    { id: 's3', action: 'M06.A01', args: { title: 'Call' }, label: 'task' },
    { id: 's4', op: 'replan', after: ['s3'], reason: 'look', label: 'rethink' },
  ] };
  const ran = async () => { const s = setup(); return { ...s, r: await execute(prev, s.opts()) }; };

  it('keeps identical steps even when labels or the replan reason are reworded', async () => {
    const { r, registry } = await ran();
    const next: Plan = { intent: 'y', steps: prev.steps.map((s) => ('op' in s && s.op === 'replan' ? { ...s, reason: 'other', label: 'b' } : { ...s, label: 'b' })) };
    expect(Object.keys(carryOver(prev, r.results, next, registry).resume).sort()).toEqual(['s1', 's2', 's3', 's4']);
  });

  it('drops a changed read and what is computed from it, but never re-runs an unchanged write', async () => {
    const { r, registry } = await ran();
    const next: Plan = { intent: 'x', steps: [{ id: 's1', action: 'M03.A03', args: {}, label: 'all leads' }, ...prev.steps.slice(1)] };
    const c = carryOver(prev, r.results, next, registry);
    expect(Object.keys(c.resume).sort()).toEqual(['s3', 's4']);
    expect(c.rewritten).toEqual([]);
  });

  it('a different write under a used id runs, with its own idempotency key', async () => {
    const { r, registry, opts, w } = await ran();
    const next: Plan = { intent: 'x', steps: [{ id: 's3', action: 'M06.A01', args: { title: 'Email' }, label: 'task' }] };
    const c = carryOver(prev, r.results, next, registry);
    expect(c).toEqual({ resume: {}, rewritten: ['s3'] });
    const again = await execute(next, opts({ resume: c.resume, keyRevision: { s3: 1 } }));
    expect(again.results.s3!.status).toBe('done');
    expect(w.tasks.map((t) => t.title)).toEqual(['Call', 'Email']);
  });
});

describe('execute: idempotency keys', () => {
  it('keeps the same scoped key on a retry', async () => {
    const keys: (string | undefined)[] = [];
    const { opts } = setup({ 'M06.A01': { handler: (_i, ctx) => {
      keys.push(ctx.idempotencyKey);
      if (keys.length === 1) throw new ActionError('TIMEOUT', 'slow');
      return { id: 'tsk_1' };
    } } });
    await execute({ intent: 'x', steps: [{ id: 's1', action: 'M06.A01', args: { title: 'a' }, label: 'create' }] }, opts({ keyScope: 'sess' }));
    expect(keys).toEqual(['sess:t1:s1', 'sess:t1:s1']);
  });
});

describe('execute: a single value where the input wants a list', () => {
  const seen: unknown[] = [];
  const listInput = { input: z.object({ contactIds: z.array(z.string()).optional(), status: z.string().optional() }), handler: (i: Record<string, unknown>) => { seen.push(i); return { items: [], total: 0 }; } };

  it('wraps a ref to one record in a one-item list, and leaves lists and other fields alone', async () => {
    seen.length = 0;
    const { opts } = setup({ 'M11.A02': listInput });
    const plan: Plan = { intent: 'x', steps: [
      { id: 's1', action: 'M03.A03', args: {}, label: 'Leads' },
      { id: 's2', action: 'M11.A02', args: { contactIds: '$s1.items[0].contactId', status: 'open' }, label: 'One contact' },
      { id: 's3', action: 'M11.A02', args: { contactIds: '$s1.items[*].contactId' }, label: 'All contacts' },
    ] };
    const r = await execute(plan, opts());
    expect(r.status).toBe('done');
    expect(seen).toEqual([{ contactIds: ['con_1'], status: 'open' }, { contactIds: ['con_1', 'con_2', 'con_3'] }]);
  });
});

describe('execute: skip reasons', () => {
  it('says a dependency was skipped, not failed, further down a chain', async () => {
    const { opts } = setup({ 'M03.A03': { handler: () => { throw new ActionError('GUARD_FAILED', 'no'); } } });
    const plan: Plan = { intent: 'x', steps: [
      { id: 's1', action: 'M03.A03', args: {}, label: 'Leads' },
      { id: 's2', action: 'M11.A02', args: { contactIds: '$s1.items[*].contactId' }, label: 'Replies' },
      { id: 's3', action: 'M49.A09', args: { teamId: '$s2.items[0].contactId' }, label: 'Workload' },
    ] };
    const r = await execute(plan, opts());
    expect(r.results.s2!.skippedBecause).toBe('depends on s1 (failed)');
    expect(r.results.s3!.skippedBecause).toBe('depends on s2 (skipped)');
  });
});
