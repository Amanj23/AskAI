/** B0 on the real catalog and seeded store with a scripted model (no key, no network). */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { createScriptedClient, type AgentEvent, type Retriever, type TurnInput } from '@askai/core';
import { createRegistry } from '@askai/catalog';
import { createCatalogRetriever, createRuntime } from '@askai/server/runtime';
import { createScriptedToolModel, createToolReplay, withToolRecording, type ReplyBlock, type ToolRequest, type ToolResponse } from './model.ts';
import { createReactSystem, toTool, trimResult, MAX_ITERATIONS, type Variant } from './react.ts';

const usage = { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 };
const reply = (...content: ReplyBlock[]): ToolResponse => ({ content, usage, model: 'claude-sonnet-5-5', durationMs: 7 });
const use = (id: string, name: string, input: unknown): ReplyBlock => ({ type: 'tool_use', id, name, input });
const text = (t: string): ReplyBlock => ({ type: 'text', text: t });

let retriever: Retriever;
beforeAll(async () => { retriever = await createCatalogRetriever('none'); }, 60_000);

async function setup(script: ToolResponse[], variant: Variant = 'b0') {
  const rt = await createRuntime({ retriever, llm: createScriptedClient([]) });
  const model = createScriptedToolModel(script);
  const system = createReactSystem(rt, { model, modelId: 'claude-sonnet-5-5', variant });
  const send = async (input: TurnInput): Promise<AgentEvent[]> => {
    const events: AgentEvent[] = [];
    await system.turn(input, (e) => events.push(e));
    return events;
  };
  const tasks = () => rt.store.c('tasks').all();
  return { rt, model, send, tasks };
}

const spans = (es: AgentEvent[]) => es.flatMap((e) => (e.kind === 'trace' ? [e.span] : []));
const kinds = (es: AgentEvent[]) => es.filter((e) => e.kind !== 'trace').map((e) => e.kind);
const lastResults = (req: ToolRequest) => req.messages.at(-1)!.content as { type: string; content: string; is_error?: boolean }[];

describe('B0 ReAct baseline', () => {
  it('runs a two-tool task: store changes, events, results fed back, usage accounted', async () => {
    const { model, send, tasks } = await setup([
      reply(use('u1', 'M06_A03', { ownerIds: ['usr_0010'], overdue: true })),
      reply(use('u2', 'M06_A01', { title: 'Chase Loren', ownerId: 'usr_0010' })),
      reply(text('Found the overdue tasks and created 1 follow-up.')),
    ]);
    const before = tasks().length;
    const es = await send({ text: 'look at overdue tasks and add a follow up' });

    expect(kinds(es)).toEqual(['step', 'step', 'final']);
    expect(tasks()).toHaveLength(before + 1);
    expect(tasks().some((t) => t.title === 'Chase Loren')).toBe(true);
    expect(lastResults(model.calls[1]!)[0]!.content).toContain('tsk_'); // raw rows reach the model in B0
    expect(model.calls[0]!).toMatchObject({ cache: false });
    expect(model.calls[0]!.tools.length).toBeGreaterThan(20);
    expect(spans(es)).toHaveLength(3);
    expect(spans(es)[0]).toMatchObject({ name: 'llm.baseline', inputTokens: 1000, outputTokens: 100 });
    expect(spans(es).reduce((n, s) => n + s.costUsd!, 0)).toBeCloseTo((3 * (1000 * 2 + 100 * 10)) / 1e6, 10);
  });

  it('holds a destructive call behind a card, runs it on yes, and leaves the store alone on no', async () => {
    for (const decision of ['yes', 'no'] as const) {
      const { rt, send } = await setup([reply(use('u1', 'M06_A10', { id: 'tsk_0024' })), reply(text('Cancelled the task.'))]);
      const hash = rt.store.hash();
      const first = await send({ text: 'cancel that task' });
      expect(kinds(first)).toEqual(['plan']);
      expect(rt.store.hash()).toBe(hash);
      const card = first.find((e) => e.kind === 'plan')!;
      const done = await send({ confirm: { planId: card.kind === 'plan' ? card.planId : '', decision } });
      expect(kinds(done)).toEqual(decision === 'yes' ? ['step', 'final'] : ['final']);
      expect(rt.store.hash() === hash).toBe(decision === 'no');
    }
  });

  it('counts repeated calls toward the bulk rule', async () => {
    const create = (i: number) => reply(use(`u${i}`, 'M06_A01', { title: `t${i}` }));
    const { send, tasks } = await setup([1, 2, 3, 4].map(create));
    const before = tasks().length;
    const es = await send({ text: 'add four tasks' });
    expect(kinds(es)).toEqual(['step', 'step', 'step', 'plan']);
    expect(tasks()).toHaveLength(before + 3);
  });

  it('answers a pending card with an edit in the same history', async () => {
    const { model, send } = await setup([reply(use('u1', 'M06_A10', { id: 'tsk_0024' })), reply(text('Which one did you mean?'))]);
    await send({ text: 'cancel that task' });
    expect(kinds(await send({ text: 'not that one' }))).toEqual(['clarify']);
    expect(model.calls[1]!.messages.at(-1)!.content).toMatchObject([{ type: 'tool_result', is_error: true }, { type: 'text', text: 'not that one' }]);
  });

  it('reports unsupported, feeds handler errors back, and stops at the iteration cap', async () => {
    const no = await setup([reply(use('u1', 'report_unsupported', { reason: 'No Instagram action.' }))]);
    expect(kinds(await no.send({ text: 'post on instagram' }))).toEqual(['unsupported']);

    const bad = await setup([reply(use('u1', 'M06_A10', { nope: 1 })), reply(use('u2', 'M06_A02', { id: 'tsk_none' })), reply(text('Failed.'))]);
    const card = (await bad.send({ text: 'x' })).find((e) => e.kind === 'plan')!;
    await bad.send({ confirm: { planId: card.kind === 'plan' ? card.planId : '', decision: 'yes' } });
    expect(lastResults(bad.model.calls[1]!)[0]).toMatchObject({ is_error: true, content: expect.stringContaining('VALIDATION') });
    expect(lastResults(bad.model.calls[2]!)[0]).toMatchObject({ is_error: true, content: expect.stringContaining('NOT_FOUND') });

    const loop = await setup(Array.from({ length: MAX_ITERATIONS }, (_, i) => reply(use(`u${i}`, 'M06_A03', {}))));
    const es = await loop.send({ text: 'x' });
    expect(es.at(-1)).toMatchObject({ kind: 'final', message: expect.stringContaining('stopped after 15'), summary: { failed: 1 } });
    expect(loop.model.calls).toHaveLength(MAX_ITERATIONS);
  });

  it('B0+ caches, offers fewer tools and trims results', async () => {
    const script = () => [reply(use('u1', 'M06_A03', { limit: 200 })), reply(text('Done.'))];
    const plain = await setup(script());
    const plus = await setup(script(), 'b0plus');
    await plain.send({ text: 'list tasks' });
    await plus.send({ text: 'list tasks' });
    expect(plus.model.calls[0]).toMatchObject({ cache: true });
    expect(plus.model.calls[0]!.tools.length).toBeLessThan(plain.model.calls[0]!.tools.length);
    expect(lastResults(plus.model.calls[1]!)[0]!.content.length).toBeLessThanOrEqual(3020);
    expect(lastResults(plain.model.calls[1]!)[0]!.content.length).toBeGreaterThan(3020);
    expect(JSON.parse(trimResult({ items: [1, 2, 3], total: 3 }, 2, 3000))).toEqual({ items: { rows: [1, 2], totalRows: 3 }, total: 3 });
  });

  it('turns every catalog action into an object-input tool with an API-safe unique name', () => {
    const tools = createRegistry().actions().map((a) => toTool(a as never));
    expect(new Set(tools.map((t) => t.name)).size).toBe(500);
    expect(tools.filter((t) => t.input_schema.type !== 'object' || !/^[a-zA-Z0-9_-]{1,64}$/.test(t.name))).toEqual([]);
  });

  it('replays a recorded reply without the inner model', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'b0-'));
    const req: ToolRequest = { model: 'm', system: 's', tools: [], messages: [{ role: 'user', content: 'hi' }], maxTokens: 10, cache: false };
    await withToolRecording(createScriptedToolModel([reply(text('yo'))]), dir).create(req);
    expect(await createToolReplay(dir).create(req)).toEqual({ ...reply(text('yo')), replayed: true });
    // a changed request (another machine's tool order) gets the run's reply at its position, and nothing past the run
    const replay = createToolReplay(dir);
    expect(await replay.create({ ...req, cache: true })).toEqual({ ...reply(text('yo')), replayed: true });
    await expect(replay.create({ ...req, cache: true })).rejects.toThrow(/no recording/);
  });
});

describe('B0 idempotency keys', () => {
  it('two systems on one store with the same turn and tool-call ids create two records', async () => {
    const rt = await createRuntime({ retriever, llm: createScriptedClient([]) });
    const before = rt.store.c('tasks').all().length;
    for (const title of ['one', 'two']) {
      const model = createScriptedToolModel([reply(use('u1', 'M06_A01', { title })), reply(text('Created.'))]);
      await createReactSystem(rt, { model, modelId: 'claude-sonnet-5-5', variant: 'b0' }).turn({ text: 'add a task' }, () => undefined);
    }
    expect(rt.store.c('tasks').all()).toHaveLength(before + 2);
  });
});
