/** HTTP + SSE API on the real catalog with a scripted model (no key, no network). */
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createScriptedClient, type AgentEvent, type LlmClient, type LlmResponse } from '@askai/core';
import { createCatalogRetriever, createRuntime } from './runtime.ts';
import { createServer, toWire, type ServerOptions } from './server.ts';

type ScriptEntry = Parameters<typeof createScriptedClient>[0][number];
const usage = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 };
const resp = (json: unknown): LlmResponse => ({ text: JSON.stringify(json), json, usage, model: 'claude-haiku-5-5', durationMs: 1 });
const retriever = createCatalogRetriever('none');

const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map((a) => a.close())); });

async function server(script: ScriptEntry[] = [], opts: ServerOptions = {}) {
  const app = await createServer({ llm: createScriptedClient(script), retriever: await retriever, logLevel: 'silent', llmMode: 'replay', ...opts });
  apps.push(app);
  return app;
}
const newSession = async (app: FastifyInstance): Promise<string> => (await app.inject({ method: 'POST', url: '/api/sessions' })).json<{ sessionId: string }>().sessionId;
const turn = (app: FastifyInstance, id: string, payload: object) => app.inject({ method: 'POST', url: `/api/sessions/${id}/turns`, payload });

interface Frame { event: string; data: AgentEvent & { ms: number } }
function frames(body: string): Frame[] {
  expect(body.endsWith('\n\n')).toBe(true);
  return body.slice(0, -2).split('\n\n').map((block) => {
    const match = /^event: (\w+)\ndata: (.+)$/.exec(block);
    expect(match, `bad frame: ${block.slice(0, 80)}`).not.toBeNull();
    return { event: match![1]!, data: JSON.parse(match![2]!) as Frame['data'] };
  });
}
const visible = (body: string): Frame[] => frames(body).filter((f) => f.event !== 'trace');

const directPlan = { intent: 'sales team workload', steps: [{ id: 's1', action: 'M49.A09', args: { teamId: 'tem_0001' }, label: 'Sales team workload' }] };
const bulkPlan = {
  intent: 'task per quiet lead',
  steps: [
    { id: 's1', action: 'M03.A03', args: { createdFrom: '@lastWeek.start', createdTo: '@lastWeek.end', replied: false, limit: 200 }, label: 'Quiet leads' },
    { id: 's2', action: 'M06.A01', forEach: '$s1.items', args: { title: 'Follow up with {{item.contactName}}', contactId: '$item.contactId', relatedEntity: { entity: 'leads', id: '$item.id' }, dueAt: '@tomorrow' }, label: 'Create follow-up tasks' },
  ],
};
const directScript = (): ScriptEntry[] => [resp({ route: 'direct', searchQuery: 'team workload', plan: directPlan })];
const bulkScript = (): ScriptEntry[] => [
  resp({ route: 'complex', searchQuery: 'leads no reply create tasks' }),
  resp({ type: 'plan', plan: bulkPlan }),
  { text: 'Created the follow-up tasks.', usage, model: 'claude-haiku-5-5', durationMs: 1 },
];

describe('HTTP API', () => {
  it('answers at / and /api with a pointer to the chat UI instead of a 404', async () => {
    const app = await server();
    for (const url of ['/', '/api']) {
      const r = await app.inject(url);
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({ message: expect.stringContaining('http://localhost:5173'), endpoints: expect.arrayContaining(['GET /api/health']) });
    }
  });

  it('reports health and counts sessions', async () => {
    const app = await server();
    const health = async () => (await app.inject('/api/health')).json<unknown>();
    expect(await health()).toEqual({ ok: true, llmMode: 'replay', models: { fast: 'claude-haiku-5-5', strong: 'claude-sonnet-5-5' }, sessions: 0 });
    expect(await newSession(app)).toMatch(/^[0-9a-f-]{36}$/);
    expect(await health()).toMatchObject({ sessions: 1 });
  });

  it('streams a direct turn as ordered SSE frames ending with "end"', async () => {
    const app = await server(directScript());
    const res = await turn(app, await newSession(app), { text: 'how busy is the sales team?' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/event-stream');
    expect(res.headers['x-accel-buffering']).toBe('no');
    expect(res.headers['cache-control']).toContain('no-cache');
    const all = visible(res.body);
    expect(all.map((f) => f.event)).toEqual(['triage', 'plan', 'step', 'final', 'end']);
    expect(all.slice(0, -1).every((f) => f.data.kind === f.event)).toBe(true);
    expect(frames(res.body).some((f) => f.event === 'trace')).toBe(true);
    expect(frames(res.body).at(-1)!.data).toEqual({ turnId: 't1', ms: expect.any(Number) });
  });

  it('ends a bulk turn on a confirm card, then executes it on confirm', async () => {
    const app = await server(bulkScript());
    const id = await newSession(app);
    const first = visible((await turn(app, id, { text: 'make follow-ups for quiet leads' })).body);
    expect(first.map((f) => f.event)).toEqual(['triage', 'plan', 'end']);
    const card = first[1]!.data;
    if (card.kind !== 'plan') throw new Error('expected a plan');
    expect(card.needsConfirmation).toBe(true);
    expect(card.confirmation?.preview[0]?.count).toBeGreaterThan(3);

    const second = visible((await turn(app, id, { confirm: { planId: card.planId, decision: 'yes' } })).body);
    expect(second.at(-1)!.event).toBe('end');
    const final = second.at(-2)!.data;
    expect(final.kind === 'final' && final.summary).toMatchObject({ done: 2, failed: 0 });
  });

  it('sends list results without their raw rows (count, ids and preview only)', async () => {
    const app = await server(directScript());
    const body = (await turn(app, await newSession(app), { text: 'sales workload' })).body;
    const step = visible(body).find((f) => f.event === 'step')!.data as unknown as { result: { handle: Record<string, unknown> } };
    expect(step.result.handle).not.toHaveProperty('data');
    expect(step.result.handle).toMatchObject({ kind: 'list', count: expect.any(Number), preview: expect.any(Array) });
  });

  it('rejects a bad body with 400 and an unknown session with 404', async () => {
    const app = await server();
    const id = await newSession(app);
    for (const payload of [{}, { text: ' ' }, { confirm: { planId: 'p-t1', decision: 'maybe' } }, { text: 'a', confirm: { planId: 'p', decision: 'no' } }]) {
      const res = await turn(app, id, payload);
      expect(res.statusCode).toBe(400);
      expect(res.json<{ message: string }>().message).toContain('body must be');
    }
    expect((await turn(app, 'nope', { text: 'hi' })).statusCode).toBe(404);
  });

  it('answers 409 while a turn is running, and frees the session even if the client disconnects', async () => {
    let release = (): void => undefined;
    let started = (): void => undefined;
    const running = new Promise<void>((r) => { started = r; });
    const gate = new Promise<void>((r) => { release = r; });
    let calls = 0;
    const llm: LlmClient = {
      async complete() {
        calls++;
        started();
        if (calls === 1) await gate;
        return resp({ route: 'smalltalk', searchQuery: '', answer: 'Hello.' });
      },
    };
    const app = await server([], { llm });
    const id = await newSession(app);
    const base = await app.listen({ host: '127.0.0.1', port: 0 });
    const abort = new AbortController();
    const res = await fetch(`${base}/api/sessions/${id}/turns`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'hi' }), signal: abort.signal });
    await running; // headers arrived before the model answered
    expect(res.status).toBe(200);
    expect((await turn(app, id, { text: 'again' })).statusCode).toBe(409);
    abort.abort();
    release();
    await expect.poll(async () => (await turn(app, id, { text: 'third' })).statusCode).toBe(200);
  });

  it('reset restores the seed state and drops sessions', async () => {
    const app = await server(bulkScript());
    const fresh = (await createRuntime({ llm: createScriptedClient([]), retriever: await retriever })).store.hash();
    const id = await newSession(app);
    const card = visible((await turn(app, id, { text: 'make follow-ups' })).body)[1]!.data;
    await turn(app, id, { confirm: { planId: card.kind === 'plan' ? card.planId : '', decision: 'yes' } });
    expect(app.runtime().store.hash()).not.toBe(fresh);

    expect((await app.inject({ method: 'POST', url: '/api/admin/reset' })).json()).toEqual({ ok: true });
    expect(app.runtime().store.hash()).toBe(fresh);
    expect((await app.inject('/api/health')).json()).toMatchObject({ sessions: 0 });
    expect((await turn(app, id, { text: 'hi' })).statusCode).toBe(404);
  });

  it('never logs request bodies or headers', async () => {
    const lines: string[] = [];
    const app = await server(directScript(), { logLevel: 'trace', logStream: { write: (l) => { lines.push(l); } } });
    const id = await newSession(app);
    const headers = { 'x-api-key': 'HEADERSECRET', 'content-type': 'application/json' };
    const url = `/api/sessions/${id}/turns`;
    const bad = await app.inject({ method: 'POST', url, headers, payload: 'BODYSECRET{' });
    expect(bad.statusCode).toBe(400);
    await app.inject({ method: 'POST', url, headers, payload: JSON.stringify({ text: 'BODYSECRET' }) });
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join('')).not.toMatch(/HEADERSECRET|BODYSECRET/);
  });
});

describe('toWire', () => {
  type Handle = NonNullable<Extract<AgentEvent, { kind: 'step' }>['result']['handle']>;
  const step = (handle: Handle): AgentEvent => ({ kind: 'step', turnId: 't1', label: 'Draft email', result: { stepId: 's1', status: 'done', attempts: 1, ms: 1, handle } });

  it('drops the rows of a list but keeps a single record, so the UI can show a draft in full', () => {
    const list = toWire(step({ stepId: 's1', kind: 'list', count: 1, ids: ['c1'], preview: [{ id: 'c1' }], data: [{ id: 'c1' }] }));
    const record = toWire(step({ stepId: 's1', kind: 'record', count: 1, ids: ['e1'], preview: [], data: { id: 'e1', body: 'Hi' } }));
    expect(list.kind === 'step' && list.result.handle?.data).toBeUndefined();
    expect(record.kind === 'step' && record.result.handle?.data).toEqual({ id: 'e1', body: 'Hi' });
  });
});
