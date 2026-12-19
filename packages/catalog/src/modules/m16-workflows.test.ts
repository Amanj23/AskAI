import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';

import mod from './m16-workflows.ts';

let store: Store;
let ctx: HandlerContext<Store>;
beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any

const tpl = (channel: 'sms' | 'email'): string => store.c('messageTemplates').find((t) => t.channel === channel && !t.archived)[0]!.id;
const goodSteps = () => [
  { type: 'send_email', templateId: tpl('email') },
  { type: 'wait', delayHours: 24 },
  { type: 'create_task', title: 'Call them', dueInHours: 48, priority: 'high' },
];

describe('M16 Workflows', () => {
  it('has the 10 catalog actions with exact names and risks', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Create workflow', 'Get workflow definition', 'List workflows', 'Add workflow step', 'Update workflow step',
      'Remove workflow step', 'Validate workflow', 'Publish workflow', 'Pause workflow', 'Get workflow execution history',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M16.A01': 'write', 'M16.A03': 'read', 'M16.A04': 'write', 'M16.A06': 'destructive', 'M16.A07': 'read', 'M16.A08': 'external', 'M16.A09': 'write', 'M16.A10': 'read' });
  });

  it('create stores typed steps with relative times as numbers, as a draft', async () => {
    const w = await run('M16.A01', { name: 'Follow-up', steps: goodSteps() });
    expect(w).toMatchObject({ status: 'draft', triggerId: null });
    expect(w.steps).toEqual([
      { id: 'ws_1', order: 0, type: 'send_email', config: { templateId: tpl('email') } },
      { id: 'ws_2', order: 1, type: 'wait', config: { delayHours: 24 } },
      { id: 'ws_3', order: 2, type: 'create_task', config: { title: 'Call them', dueInHours: 48, priority: 'high' } },
    ]);
  });

  it('step schema rejects dates and unknown types; refs are checked', async () => {
    const parse = (steps: unknown) => act('M16.A01').input.safeParse({ name: 'x', steps });
    expect(parse([{ type: 'create_task', title: 'x', dueAt: '2026-12-25T10:00:00Z' }]).success).toBe(false);
    expect(parse([{ type: 'create_task', title: 'x', dueInHours: '2 days' }]).success).toBe(false);
    expect(parse([{ type: 'wait', delayHours: 0 }]).success).toBe(false);
    expect(parse([{ type: 'webhook', url: 'x' }]).success).toBe(false);
    await expect(run('M16.A01', { name: 'x', steps: [{ type: 'send_email', templateId: 'tpl_9999' }] })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(run('M16.A01', { name: 'x', steps: [{ type: 'send_sms', templateId: tpl('email') }] })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M16.A01', { name: 'x', steps: [{ type: 'add_tag', tagId: 'tag_9999' }] })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const off = store.c('users').find((u) => u.status === 'deactivated')[0]!;
    await expect(run('M16.A01', { name: 'x', steps: [{ type: 'create_task', title: 't', dueInHours: 1, ownerId: off.id }] })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('add / update / remove steps keep order contiguous and ids unique', async () => {
    const w = await run('M16.A01', { name: 'Edit me', steps: goodSteps() });
    const inserted = await run('M16.A04', { id: w.id, step: { type: 'wait', delayHours: 2 }, position: 1 });
    expect(inserted.steps.map((s: { type: string; order: number }) => [s.type, s.order])).toEqual([['send_email', 0], ['wait', 1], ['wait', 2], ['create_task', 3]]);
    expect(new Set(inserted.steps.map((s: { id: string }) => s.id)).size).toBe(4);
    await expect(run('M16.A04', { id: w.id, step: { type: 'wait', delayHours: 1 }, position: 9 })).rejects.toMatchObject({ code: 'VALIDATION' });
    const target = inserted.steps[1].id as string;
    const updated = await run('M16.A05', { id: w.id, stepId: target, step: { type: 'wait', delayHours: 72 } });
    expect(updated.steps[1]).toMatchObject({ id: target, order: 1, config: { delayHours: 72 } });
    await expect(run('M16.A05', { id: w.id, stepId: 'ws_99', step: { type: 'wait', delayHours: 1 } })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const removed = await run('M16.A06', { id: w.id, stepId: target });
    expect(removed.steps.map((s: { order: number }) => s.order)).toEqual([0, 1, 2]);
    await expect(run('M16.A06', { id: w.id, stepId: target })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('published workflows cannot be edited until paused', async () => {
    const w = await run('M16.A01', { name: 'Live', steps: goodSteps() });
    await run('M16.A08', { id: w.id });
    await expect(run('M16.A04', { id: w.id, step: { type: 'wait', delayHours: 1 } })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M16.A06', { id: w.id, stepId: 'ws_1' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await run('M16.A09', { id: w.id });
    expect((await run('M16.A04', { id: w.id, step: { type: 'wait', delayHours: 1 } })).steps).toHaveLength(4);
  });

  it('validate: empty workflow and bad config are errors; missing trigger and trailing wait are warnings', async () => {
    const empty = await run('M16.A01', { name: 'Empty' });
    expect(await run('M16.A07', { id: empty.id })).toMatchObject({ valid: false, errorCount: 1 });
    const w = await run('M16.A01', { name: 'Ok', steps: [{ type: 'send_sms', templateId: tpl('sms') }, { type: 'wait', delayHours: 5 }] });
    const v = await run('M16.A07', { id: w.id });
    expect(v).toMatchObject({ valid: true, errorCount: 0, warningCount: 2 });
    // legacy seeded steps only carry { note }, which is not a valid typed config
    const legacy = store.c('workflows').find((x) => x.steps.some((s) => 'note' in s.config))[0]!;
    const lv = await run('M16.A07', { id: legacy.id });
    expect(lv.valid).toBe(false);
    // a template archived after the fact makes the workflow invalid
    store.c('messageTemplates').update(tpl('sms'), { archived: true });
    expect((await run('M16.A07', { id: w.id })).valid).toBe(false);
  });

  it('publish requires validation to pass and leaves the workflow untouched otherwise', async () => {
    const empty = await run('M16.A01', { name: 'Empty' });
    await expect(run('M16.A08', { id: empty.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(store.c('workflows').require(empty.id).status).toBe('draft');
    const w = await run('M16.A01', { name: 'Good', steps: goodSteps() });
    expect(await run('M16.A08', { id: w.id })).toMatchObject({ status: 'published' });
    await expect(run('M16.A08', { id: w.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M16.A09', { id: empty.id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    expect(await run('M16.A09', { id: w.id })).toMatchObject({ status: 'paused' });
    expect(await run('M16.A08', { id: w.id })).toMatchObject({ status: 'published' });
  });

  it('execution history lists runs newest first with a summary', async () => {
    const wf = store.c('workflows').all().find((w) => store.c('workflowRuns').count((r) => r.workflowId === w.id) > 2)!;
    const h = await run('M16.A10', { id: wf.id, limit: 200 });
    expect(h.total).toBe(store.c('workflowRuns').count((r) => r.workflowId === wf.id));
    expect(h.summary.running + h.summary.completed + h.summary.failed).toBe(h.total);
    const starts = h.items.map((r: { startedAt: string }) => r.startedAt);
    expect([...starts].sort().reverse()).toEqual(starts);
    const failed = await run('M16.A10', { id: wf.id, status: 'failed' });
    expect(failed.items.every((r: { status: string }) => r.status === 'failed')).toBe(true);
    await expect(run('M16.A10', { id: 'wfl_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
