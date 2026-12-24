/** The runner on real dev scenarios, the real catalog and seeded store, with a scripted model (no key, no network). */
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { createScriptedClient, type AgentEvent, type LlmResponse, type Plan, type Retriever, type ScriptEntry, type TurnInput } from '@askai/core';
import { createCatalogRetriever } from '@askai/server/runtime';
import { createSeededStore } from '@askai/store';
import { loadScenarios, type Scenario } from '../scenarios/schema.ts';
import { runScenario, type System } from './run.ts';

const usage = { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 };
const resp = (json: unknown, over: Partial<LlmResponse> = {}): LlmResponse =>
  ({ text: JSON.stringify(json), json, usage, model: 'claude-haiku-5-5', durationMs: 1, ...over });
const say = (text: string): LlmResponse => ({ text, usage, model: 'claude-haiku-5-5', durationMs: 1 });

const dev = loadScenarios(join(dirname(fileURLToPath(import.meta.url)), '../../scenarios/dev'));
const scenario = (id: string): Scenario => dev.find((s) => s.id === id)!;
let retriever: Retriever;
beforeAll(async () => { retriever = await createCatalogRetriever('none'); }, 60_000);

const run = (s: Scenario, script: ScriptEntry[]) => runScenario(s, 1, { retriever, llm: () => createScriptedClient(script) });

const direct = (args: Record<string, unknown>): ScriptEntry[] => [resp({
  route: 'direct', searchQuery: 'create contact',
  plan: { intent: 'create a contact', steps: [{ id: 's1', action: 'M01.A01', args, label: 'Create contact Sarah' }] },
})];

// Same plan as packages/server/src/runtime.test.ts.
const quietLeads: Plan = {
  intent: 'follow up quiet leads from last week',
  steps: [
    { id: 's1', action: 'M03.A03', args: { createdFrom: '@lastWeek.start', createdTo: '@lastWeek.end', replied: false, limit: 200 }, label: 'Leads from last week with no reply' },
    { id: 's2', action: 'M21.A03', args: { contactIds: '$s1.items[*].contactId', statuses: ['booked'], limit: 200 }, label: 'Their booked appointments' },
    { id: 's3', op: 'exclude', from: '$s1', by: 'contactId', in: ['$s2.items[*].contactId'], label: 'Drop leads with a booking' },
    { id: 's4', action: 'M49.A09', args: { teamId: 'tem_0001' }, label: 'Sales team workload' },
    { id: 's5', op: 'filter', from: '$s4', where: [{ field: 'available', op: 'eq', value: true }], label: 'Available reps' },
    { id: 's6', op: 'assign_round_robin', items: '$s3', to: '$s5[*].userId', as: 'repId', label: 'Spread leads across reps' },
    { id: 's7', action: 'M03.A05', forEach: '$s6', args: { leadId: '$item.id', ownerId: '$item.repId' }, label: 'Assign each lead' },
    { id: 's8', action: 'M06.A01', forEach: '$s6', args: { title: 'Follow up with {{item.contactName}}', ownerId: '$item.repId', contactId: '$item.contactId', relatedEntity: { entity: 'leads', id: '$item.id' }, dueAt: '@tomorrow' }, label: 'Create follow-up tasks' },
  ],
};

describe('runScenario on dev scenarios', () => {
  it('passes a direct scenario and records one model call', async () => {
    const r = await run(scenario('dev-direct-01'), direct({ firstName: 'Sarah', email: 'sarah@northwind-supplies.example' }));
    expect(r.failures).toEqual([]);
    expect(r.requests).toHaveLength(1);
    expect(r.requests[0]).toMatchObject({ llmCalls: 1, inputTokens: 1000, outputTokens: 100, route: 'direct', path: 'fast', confirmMs: null });
    expect(r.requests[0]!.costUsd).toBeCloseTo((1000 * 0.1 + 100 * 0.5) / 1e6, 10);
    expect(r.requests[0]!.ttfurMs).toBeLessThanOrEqual(r.requests[0]!.e2eMs);
  });

  it('fails a wrong plan with readable reasons', async () => {
    const r = await run(scenario('dev-direct-01'), direct({ firstName: 'Sara', email: 'sara@wrong.example' }));
    expect(r.passed).toBe(false);
    expect(r.failures.join('\n')).toMatch(/turn 1: params of M01\.A01: got .*sara@wrong\.example.*expected/);
  });

  it('labels a run whose turns pass but whose end state is wrong as "state", and a thrown run as "crash"', async () => {
    const base = scenario('dev-direct-01');
    const unmet: Scenario = { ...base, assertions: [{ unchanged: true }] };
    const args = { firstName: 'Sarah', email: 'sarah@northwind-supplies.example' };
    expect((await run(unmet, direct(args))).failureType).toBe('state');
    expect((await run(base, direct(args))).failureType).toBeUndefined();
    const crashed = await runScenario(base, 1, { retriever, llm: () => { throw new Error('no client'); } });
    expect(crashed.failureType).toBe('crash');
  });

  it('passes the complex example through the confirmation card (yes), and replay time counts as latency', async () => {
    const r = await run(scenario('dev-complex-01'), [
      resp({ route: 'complex', searchQuery: 'leads no reply appointments reps tasks' }, { replayed: true, durationMs: 5000 }),
      resp({ type: 'plan', plan: quietLeads }),
      say('Assigned 10 quiet leads and created 10 follow-up tasks.'),
    ]);
    expect(r.failures).toEqual([]);
    expect(r.requests[0]).toMatchObject({ llmCalls: 3, path: 'planner' });
    expect(r.requests[0]!.ttfurMs).toBeGreaterThanOrEqual(5000);
    expect(r.requests[0]!.confirmMs).not.toBeNull();
  });

  it('cancels on "no" and leaves the store unchanged', async () => {
    const r = await run(scenario('dev-cancel-01'), [
      resp({ route: 'complex', searchQuery: 'cancel overdue tasks' }),
      resp({ type: 'plan', plan: { intent: 'cancel overdue tasks', steps: [
        { id: 's1', action: 'M06.A03', args: { ownerIds: ['usr_0010'], overdue: true, limit: 200 }, label: 'Overdue tasks' },
        { id: 's2', action: 'M06.A10', forEach: '$s1', args: { id: '$item.id' }, label: 'Cancel each' },
      ] } }),
    ]);
    expect(r.failures).toEqual([]);
  });
});

describe('confirmation replies (A-04)', () => {
  const card = (planId: string): AgentEvent => ({ kind: 'plan', turnId: 't', planId, needsConfirmation: true, plan: { intent: 'x', steps: [] } });
  const final: AgentEvent = { kind: 'final', turnId: 't', message: 'ok', summary: { done: 0, failed: 0, skipped: 0, pending: 0 } };

  async function play(confirm: string | undefined, confirmation: boolean) {
    const inputs: TurnInput[] = [];
    const system = (): System => ({
      async turn(input, emit) {
        inputs.push(input);
        const asks = 'text' in input && inputs.length <= 2;
        emit(asks ? card(`p${inputs.length}`) : final);
      },
    });
    const s: Scenario = {
      ...scenario('dev-direct-01'), assertions: [],
      turns: [{ user: 'do it', oracle: [], expect: { outcome: 'answer', confirmation, ...(confirm ? { confirm } : {}) } }],
    };
    const r = await runScenario(s, 1, { retriever, llm: () => createScriptedClient([]), system });
    return { r, inputs };
  }

  it('says yes by default and no when told to', async () => {
    expect((await play(undefined, true)).inputs[1]).toEqual({ confirm: { planId: 'p1', decision: 'yes' } });
    const no = await play('no', true);
    expect(no.inputs[1]).toEqual({ confirm: { planId: 'p1', decision: 'no' } });
    expect(no.r.failures).toEqual([]);
  });

  it('sends an edit as a new request, then accepts the revised card', async () => {
    const { r, inputs } = await play('only the high ones', true);
    expect(inputs).toEqual([{ text: 'do it' }, { text: 'only the high ones' }, { confirm: { planId: 'p2', decision: 'yes' } }]);
    expect(r.requests.map((q) => q.kind)).toEqual(['message', 'edit']);
  });

  it('fails when a card appears that was not expected', async () => {
    expect((await play(undefined, false)).r.failures).toEqual(['turn 1: confirmation was requested but not expected']);
  });
});

describe('action and parameter scores (R-42)', () => {
  it('scores a real run, and counts the turns a crash skipped as misses', async () => {
    const good = await run(scenario('dev-direct-01'), direct({ firstName: 'Sarah', email: 'sarah@northwind-supplies.example' }));
    expect(good.scores!.paramsChecked).toBeGreaterThan(0);
    expect(good.scores).toMatchObject({ hit: good.scores!.required, paramsMatched: good.scores!.paramsChecked });
    const crashed = await runScenario(scenario('dev-direct-01'), 1, { retriever, llm: () => { throw new Error('no client'); } });
    expect(crashed.scores).toMatchObject({ paramsChecked: good.scores!.paramsChecked, paramsMatched: 0, hit: 0 });
  });
});

describe('execution traces (R-55)', () => {
  const script = (): ScriptEntry[] => [
    resp({ route: 'complex', searchQuery: 'leads no reply appointments reps tasks' }),
    resp({ type: 'plan', plan: quietLeads }),
    say('Assigned 10 quiet leads and created 10 follow-up tasks.'),
  ];

  it('writes one JSONL file per scenario-run, in order, with ids, counts and codes but no record data', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'askai-traces-'));
    try {
      const r = await runScenario(scenario('dev-complex-01'), 2, { retriever, llm: () => createScriptedClient(script()), traceDir: dir });
      expect(r.failures).toEqual([]);
      expect(readdirSync(dir)).toEqual(['dev-complex-01.run2.jsonl']);
      const text = readFileSync(join(dir, 'dev-complex-01.run2.jsonl'), 'utf8');
      const lines = text.trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
      expect(lines.map((l) => l.seq)).toEqual(lines.map((_, i) => i + 1));
      expect(lines[0]).toMatchObject({ type: 'input', turn: 1 });
      expect(lines.at(-1)).toMatchObject({ type: 'result', passed: true });
      expect(lines.filter((l) => l.type === 'trace' && l.kind === 'llm').map((l) => l.purpose)).toEqual(['triage', 'planner', 'summary']);
      expect(lines.some((l) => l.name === 'retrieve')).toBe(true);
      expect(lines.some((l) => l.name === 'preview')).toBe(true);
      expect(lines).toContainEqual(expect.objectContaining({ type: 'step', source: 'M06.A01', status: 'done', count: 10 }));
      expect(text).not.toMatch(/"(data|preview|handle|args)":/);
      for (const c of createSeededStore().c('contacts').all()) if (c.email) expect(text).not.toContain(c.email);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
