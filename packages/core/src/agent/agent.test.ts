/** Agent turn tests (C3.6–C3.8): scripted LLM, fake registry over an in-memory world, real BM25 retriever. */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ActionError, type ActionDef, type AgentEvent, type Clock, type LlmResponse, type ModuleDef, type Plan, type Registry, type RiskLevel } from '../types.ts';
import type { ChangeRecorder } from '../exec/executor.ts';
import { createRetriever } from '../retrieval/index.ts';
import { createScriptedClient, type ScriptEntry } from '../llm/scripted.ts';
import { createAgent, MULTI_PART_K, SMALL_PLANNER_K } from './agent.ts';
import { toHandle, validatePlan } from '../plan/index.ts';
import { stepOutcomes } from './session.ts';
import { ANSWER_KIND_NOTE, PLANNER_SYSTEM, TRIAGE_SYSTEM } from './prompts.ts';
import { isSymbolicDate } from '../dates.ts';

const FAST = 'claude-haiku-5-5';
const STRONG = 'claude-sonnet-5-5';
const clock: Clock = { now: () => new Date('2026-12-17T10:00:00+05:30'), timeZone: 'Asia/Kolkata' };
const usage = { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 };

/* ---------- in-memory world ---------- */
type Row = Record<string, unknown> & { id: string };
interface World { contacts: Row[]; tasks: Row[]; emails: Row[]; log: { k: 'c' | 'u' | 'x'; entity: string; id: string }[]; searches: number }
const LONG = `SECRETNOTE ${'x'.repeat(200)} TAILMARK`;
function makeWorld(): World {
  return {
    contacts: [
      { id: 'con_1', name: 'Ana Stone', email: 'ana.stone@x.io', note: LONG },
      { id: 'con_2', name: 'Ana Ray', email: 'ana.ray@x.io' },
      { id: 'con_3', name: 'Bo Lee', email: 'bo@x.io' },
      { id: 'con_4', name: 'Cy Tan', email: 'cy@x.io', note: LONG },
      { id: 'con_5', name: 'Di Park', email: 'di@x.io', note: LONG },
    ],
    tasks: [], emails: [], log: [], searches: 0,
  };
}

function build(w: World): Registry {
  const act = (id: ActionDef['id'], name: string, description: string, risk: RiskLevel, entity: string, input: z.ZodType, handler: (i: never, ctx: never) => unknown, kind: ActionDef['kind'] = 'custom'): ActionDef => ({
    id, moduleId: id.split('.')[0] as ActionDef['moduleId'], key: name.toLowerCase().replace(/\W+/g, '_'), name, description, kind, risk, entity,
    input, output: z.unknown(), synonyms: [], idempotent: risk === 'read', handler: handler as ActionDef['handler'],
  });
  const taskById = (id: string): Row => w.tasks.find((t) => t.id === id) ?? (() => { throw new ActionError('NOT_FOUND', `task ${id} not found`); })();
  const search = (rows: Row[]) => (i: { query?: string }) => { w.searches++; const q = i.query?.toLowerCase(); return { items: q ? rows.filter((r) => JSON.stringify(r).toLowerCase().includes(q)) : rows }; };
  const create = (entity: string, rows: Row[], prefix: string) => (i: Record<string, unknown>, ctx: { idempotencyKey?: string }): Row => {
    const dup = rows.find((r) => r.key && r.key === ctx.idempotencyKey);
    if (dup) return dup;
    const row: Row = { id: `${prefix}_${rows.length + 1}`, ...i, status: 'open', ...(ctx.idempotencyKey ? { key: ctx.idempotencyKey } : {}) };
    rows.push(row); w.log.push({ k: 'c', entity, id: row.id });
    return row;
  };
  const actions = [
    act('M01.A01', 'Search contacts', 'Find contacts by name or email.', 'read', 'contacts', z.object({ query: z.string().optional() }), search(w.contacts), 'search'),
    act('M01.A02', 'Create contact', 'Add a new contact.', 'write', 'contacts', z.object({ name: z.string().min(1) }), create('contacts', w.contacts, 'con'), 'create'),
    act('M02.A01', 'Create task', 'Create a task, optionally linked to a contact.', 'write', 'tasks', z.object({ title: z.string().min(1), contactId: z.string().optional(), dueDate: z.string().optional() }), create('tasks', w.tasks, 'tsk'), 'create'),
    act('M02.A02', 'Cancel task', 'Cancel a task.', 'write', 'tasks', z.object({ taskId: z.string() }), ({ taskId }: { taskId: string }) => {
      const t = taskById(taskId);
      if (t.status === 'cancelled') throw new ActionError('CONFLICT', 'already cancelled');
      t.status = 'cancelled'; w.log.push({ k: 'u', entity: 'tasks', id: taskId });
      return t;
    }, 'transition'),
    act('M02.A03', 'Set task due date', 'Change when a task is due.', 'write', 'tasks', z.object({ taskId: z.string(), dueDate: z.string() }), ({ taskId, dueDate }: { taskId: string; dueDate: string }) => {
      const t = taskById(taskId); t.dueDate = dueDate; w.log.push({ k: 'u', entity: 'tasks', id: taskId });
      return t;
    }, 'patch'),
    act('M02.A04', 'Delete task', 'Permanently delete a task.', 'destructive', 'tasks', z.object({ taskId: z.string() }), ({ taskId }: { taskId: string }) => { w.tasks.splice(w.tasks.indexOf(taskById(taskId)), 1); return { id: taskId }; }),
    act('M02.A05', 'List tasks', 'List tasks.', 'read', 'tasks', z.object({}), () => ({ items: w.tasks }), 'search'),
    act('M03.A01', 'Search emails', 'Find sent or received emails.', 'read', 'emails', z.object({ query: z.string().optional() }), search(w.emails), 'search'),
    act('M03.A02', 'Send email', 'Send an email to a contact now.', 'external', 'emails', z.object({ to: z.string(), subject: z.string() }), create('emails', w.emails, 'eml')),
    act('M03.A03', 'Draft email', 'Save an email draft; sends nothing.', 'write', 'emails', z.object({ to: z.string(), subject: z.string() }), create('emails', w.emails, 'eml'), 'create'),
  ];
  const modules: ModuleDef[] = [
    { id: 'M01', key: 'contacts', name: 'Contacts', description: 'People and companies.', entity: 'contacts', actions: actions.filter((a) => a.moduleId === 'M01') },
    { id: 'M02', key: 'tasks', name: 'Tasks', description: 'Work items with due dates.', entity: 'tasks', actions: actions.filter((a) => a.moduleId === 'M02') },
    { id: 'M03', key: 'email', name: 'Email', description: 'Email messages and drafts.', entity: 'emails', actions: actions.filter((a) => a.moduleId === 'M03') },
  ];
  return {
    modules: () => modules, actions: () => actions, action: (id) => actions.find((a) => a.id === id),
    entityCard: (entity) => ({ entity, fields: [{ name: 'id', type: 'id' }, { name: 'name', type: 'string' }], sample: {} }),
  };
}

/* ---------- scripted responses ---------- */
const resp = (json: unknown, model = FAST): LlmResponse => ({ text: JSON.stringify(json), json, usage, model, durationMs: 1 });
const triage = (o: Record<string, unknown>): ScriptEntry => resp({ searchQuery: 'tasks', ...o });
const planner = (o: Record<string, unknown>): ScriptEntry => resp(o, STRONG);
const summary = (text: string): ScriptEntry => ({ text, usage, model: FAST, durationMs: 1 });
const taskStep = (id: string, title: string, extra: Record<string, unknown> = {}) => ({ id, action: 'M02.A01', args: { title }, label: `Create task ${title}`, ...extra });
const directTask = (title: string): ScriptEntry => triage({ route: 'direct', plan: { intent: title, steps: [taskStep('s1', title)] } });
const bulkPlan = { intent: 'task per contact', steps: [
  { id: 's1', action: 'M01.A01', args: {}, label: 'All contacts' },
  { id: 's2', action: 'M02.A01', forEach: '$s1', args: { title: 'Follow up {{item.name}}', contactId: '$item.id' }, label: 'Create tasks' },
] };

async function setup(script: ScriptEntry[], config: Parameters<typeof createAgent>[0]['config'] = {}, extend: (r: Registry) => Registry = (r) => r) {
  const w = makeWorld();
  const registry = extend(build(w));
  const llm = createScriptedClient(script);
  const recordChanges: ChangeRecorder = async (fn) => {
    const n = w.log.length;
    const value = await fn();
    const ch = w.log.slice(n);
    return { value, changes: {
      created: ch.filter((c) => c.k === 'c').map(({ entity, id }) => ({ entity, id })),
      updated: ch.filter((c) => c.k === 'u').map(({ entity, id }) => ({ entity, id, before: {}, after: {} })),
      deleted: [], external: [],
    } };
  };
  const agent = createAgent({
    registry, retriever: await createRetriever({ registry, embedder: null }), llm, clock, models: { fast: FAST, strong: STRONG }, recordChanges, config,
    makeContext: (idempotencyKey) => ({ store: w, clock, actor: { userId: 'usr_1', name: 'Admin', role: 'admin' }, ...(idempotencyKey ? { idempotencyKey } : {}) }),
  });
  const session = agent.newSession('s');
  const events: AgentEvent[] = [];
  const say = async (text: string): Promise<AgentEvent[]> => { const from = events.length; await agent.turn(session, { text }, (e) => events.push(e)); return events.slice(from); };
  const press = async (decision: 'yes' | 'no'): Promise<AgentEvent[]> => {
    const planId = (session.pending as { planId: string }).planId;
    const from = events.length;
    await agent.turn(session, { confirm: { planId, decision } }, (e) => events.push(e));
    return events.slice(from);
  };
  return { w, llm, agent, session, say, press, purposes: () => llm.calls.map((c) => c.purpose) };
}
const kinds = (es: AgentEvent[]): string[] => es.map((e) => e.kind).filter((k) => k !== 'trace' && k !== 'triage');
const finalOf = (es: AgentEvent[]) => es.filter((e): e is Extract<AgentEvent, { kind: 'final' }> => e.kind === 'final');

describe('agent turn', () => {
  it('1. direct request: one LLM call, template answer, action executed', async () => {
    const a = await setup([directTask('Call Ana')]);
    const es = await a.say('create a task to call Ana');
    expect(a.llm.calls).toHaveLength(1);
    expect(a.purposes()).toEqual(['triage']);
    expect(a.w.tasks).toHaveLength(1);
    expect(finalOf(es)).toHaveLength(1);
    expect(finalOf(es)[0]!.message).toBe('Create task Call Ana: done. tsk_1 (Call Ana)');
    expect(finalOf(es)[0]!.summary).toEqual({ done: 1, failed: 0, skipped: 0, pending: 0 });
    expect(a.session.lastPlan?.executed).toBe(true);
    expect(a.session.focus['tasks']).toEqual(['tsk_1']);
    expect(a.session.turnSummaries).toHaveLength(1);
  });

  it('2. complex request: triage + planner + summary, events in order', async () => {
    const a = await setup([triage({ route: 'complex' }), planner({ type: 'plan', plan: bulkPlan }), summary('Created 5 tasks.')], { bulkThreshold: 10 });
    const es = await a.say('follow up with everyone');
    expect(a.purposes()).toEqual(['triage', 'planner', 'summary']);
    expect(a.llm.calls[1]!.model).toBe(STRONG);
    expect(es[0]!.kind).toBe('trace');
    const k = kinds(es);
    expect(k[0]).toBe('plan');
    expect(k.at(-1)).toBe('final');
    expect(k.slice(1, -1).every((x) => x === 'step')).toBe(true);
    expect(finalOf(es)[0]!.message).toBe('Created 5 tasks.');
    expect(a.w.tasks).toHaveLength(5);
  });

  it('1b. direct with a lookup first (find the named record, then act): still one model call (D-35)', async () => {
    const plan = { intent: 'task for Bo', steps: [
      { id: 's1', action: 'M01.A01', args: { query: 'Bo Lee' }, expect: 'one', label: 'Find Bo Lee' },
      { id: 's2', action: 'M02.A01', args: { title: 'Call Bo', contactId: '$s1.items[0].id' }, label: 'Create task' },
    ] };
    const a = await setup([triage({ route: 'direct', plan })]);
    await a.say('make a task to call Bo Lee');
    expect(a.purposes()).toEqual(['triage']);
    expect(a.w.tasks).toEqual([expect.objectContaining({ title: 'Call Bo', contactId: 'con_3' })]);
  });

  it.each([['<task id for Call Ana>', 'WRONG_ID'], ['$task_id', 'BAD_REF']])('1f. a fast-path plan with the placeholder id %s goes to the planner, and nothing runs on it', async (taskId, code) => {
    const placeholder = { intent: 'cancel', steps: [{ id: 's1', action: 'M02.A02', args: { taskId }, label: 'Cancel the task' }] };
    const a = await setup([triage({ route: 'direct', changes: true, plan: placeholder }), planner({ type: 'plan', plan: { intent: 'x', steps: [taskStep('s1', 'A')] } })]);
    const es = await a.say('cancel the task to call Ana');
    expect(a.purposes()).toEqual(['triage', 'planner']);
    expect(a.w.tasks).toHaveLength(1);
    expect(validatePlan(placeholder as Plan, build(makeWorld())).errors.map((e) => e.code)).toEqual([code]);
    expect(finalOf(es)[0]!.summary.failed).toBe(0);
  });

  it('1c. a "direct" triage plan of the wrong shape goes to the planner: a write before the last step, or an operator', async () => {
    const twoWrites = { intent: 'x', steps: [taskStep('s1', 'A'), taskStep('s2', 'B')] };
    const a = await setup([triage({ route: 'direct', plan: twoWrites }), planner({ type: 'plan', plan: { intent: 'x', steps: [taskStep('s1', 'A')] } })]);
    await a.say('two tasks');
    expect(a.purposes()).toEqual(['triage', 'planner']);
    const withOp = { intent: 'x', steps: [{ id: 's1', action: 'M01.A01', args: {}, label: 'all' }, { id: 's2', op: 'limit', from: '$s1', n: 1, label: 'first' }] };
    const b = await setup([triage({ route: 'direct', plan: withOp }), planner({ type: 'plan', plan: { intent: 'x', steps: [taskStep('s1', 'A')] } })]);
    await b.say('first contact');
    expect(b.purposes()).toEqual(['triage', 'planner']);
  });

  it('1e. triage says the request changes something but the fast-path plan only looks up: it goes to the planner (D-46)', async () => {
    const lookupOnly = { intent: 'cancel', steps: [{ id: 's1', action: 'M01.A01', args: { query: 'Bo Lee' }, expect: 'one', label: 'Find Bo Lee' }] };
    const a = await setup([triage({ route: 'direct', changes: true, plan: lookupOnly }), planner({ type: 'plan', plan: { intent: 'x', steps: [taskStep('s1', 'Call Bo')] } })]);
    await a.say('make a task to call Bo Lee');
    expect(a.purposes()).toEqual(['triage', 'planner']);
    expect(a.w.tasks).toHaveLength(1);
    const read = await setup([triage({ route: 'direct', changes: false, plan: lookupOnly }), summary('Bo Lee is con_3.')]);
    await read.say('find Bo Lee');
    expect(read.purposes()).toEqual(['triage', 'summary']); // a read that matches stays on the fast path
  });

  it('1d. a direct read gets a written answer (summary), a direct write a template (D-40)', async () => {
    const plan = { intent: 'list contacts', steps: [{ id: 's1', action: 'M01.A01', args: { query: 'Ana' }, label: 'Find contacts named Ana' }] };
    const a = await setup([triage({ route: 'direct', plan }), summary('There are 2 contacts named Ana: Ana Stone and Ana Ray.')]);
    const es = await a.say('which Anas do we have');
    expect(a.purposes()).toEqual(['triage', 'summary']);
    expect(finalOf(es)[0]!.message).toContain('Ana Stone and Ana Ray');
  });

  it('2b. a summary with a number not in the results is replaced by a plain report from the ledger', async () => {
    const a = await setup([triage({ route: 'complex' }), planner({ type: 'plan', plan: bulkPlan }), summary('Created 7 tasks for 3 people.')], { bulkThreshold: 10 });
    const es = await a.say('follow up with everyone');
    const msg = finalOf(es)[0]!.message;
    expect(msg).not.toContain('7');
    expect(msg).toContain('Create tasks: done (5)');
  });

  it('2c. an approval is used once: if the run stops early (replan gave up), a second "yes" cannot write again', async () => {
    const plan = { intent: 'tasks then rethink', steps: [...bulkPlan.steps, { id: 's3', op: 'replan', after: ['s2'], reason: 'check what was created', label: 'Rethink' }] };
    const a = await setup([triage({ route: 'complex' }), planner({ type: 'plan', plan }), planner({ type: 'unsupported', reason: 'cannot continue', nearest: [] })]);
    await a.say('follow up with everyone, then decide');
    const planId = (a.session.pending as { planId: string }).planId;
    await a.agent.turn(a.session, { confirm: { planId, decision: 'yes' } }, () => undefined);
    const after = a.w.tasks.length;
    expect(after).toBe(5);
    const es: AgentEvent[] = [];
    await a.agent.turn(a.session, { confirm: { planId, decision: 'yes' } }, (e) => es.push(e));
    expect(a.w.tasks).toHaveLength(after);
    expect(finalOf(es)[0]!.message).toBe('There is nothing waiting for confirmation.');
  });

  it('3. invalid plan: one repair call, then success', async () => {
    const bad = { type: 'plan', plan: { intent: 'x', steps: [{ id: 's1', action: 'M99.A01', args: {}, label: 'bad' }] } };
    const a = await setup([triage({ route: 'complex' }), planner(bad), planner({ type: 'plan', plan: { intent: 'x', steps: [taskStep('s1', 'Review')] } })]);
    const es = await a.say('please review');
    expect(a.purposes()).toEqual(['triage', 'planner', 'repair']);
    expect(a.llm.calls[2]!.messages.at(-1)!.content).toContain('M99.A01');
    expect(a.w.tasks).toHaveLength(1);
    expect(finalOf(es)[0]!.message).toContain('done');
  });

  /** Adds a write that takes an `id`, and task ids with a prefix, so the preview can tell a contact's id from a task's. */
  const withCloseTask = (r: Registry): Registry => {
    const cancel = r.action('M02.A02')!;
    const close: ActionDef = { ...cancel, id: 'M02.A06', key: 'close_task', name: 'Close task', input: z.object({ id: z.string() }), handler: (() => ({ id: 'tsk_1' })) as ActionDef['handler'] };
    return {
      ...r,
      actions: () => [...r.actions(), close], action: (id) => (id === close.id ? close : r.action(id)),
      entityCard: (entity) => ({ ...r.entityCard(entity)!, sample: entity === 'tasks' ? { id: 'tsk_0' } : {} }),
    };
  };

  it('3b. a plan the preview rejects (a wrong-entity id) gets one repair round, first turn and follow-up', async () => {
    const wrong = { type: 'plan', plan: { intent: 'x', steps: [
      { id: 's1', action: 'M01.A01', args: { query: 'Bo Lee' }, expect: 'one', label: 'Find Bo Lee' },
      { id: 's2', action: 'M02.A06', args: { id: '$s1.items[0].id' }, label: 'Close' },
    ] } };
    const good = { type: 'plan', plan: { intent: 'x', steps: [taskStep('s1', 'Call Bo')] } };
    for (const route of ['complex', 'followup']) {
      const a = await setup([triage({ route }), planner(wrong), planner(good)], {}, withCloseTask);
      const es = await a.say('cancel the task of Bo Lee');
      expect(a.purposes()).toEqual(['triage', 'planner', 'repair']);
      expect(a.llm.calls[2]!.messages.at(-1)!.content).toContain('con_3');
      expect(a.w.tasks.map((t) => t.title)).toEqual(['Call Bo']);
      expect(finalOf(es)).toHaveLength(1);
    }
    const twice = await setup([triage({ route: 'complex' }), planner(wrong), planner(wrong)], {}, withCloseTask);
    const es = await twice.say('cancel the task of Bo Lee');
    expect(twice.purposes()).toEqual(['triage', 'planner', 'repair']);
    expect(finalOf(es)[0]!.message).toMatch(/^I couldn't build a valid plan: .*con_3/);
    expect(twice.w.log).toHaveLength(0);
  });

  it('4. invalid twice: honest final, nothing executed', async () => {
    const bad = planner({ type: 'plan', plan: { intent: 'x', steps: [{ id: 's1', action: 'M99.A01', args: {}, label: 'bad' }] } });
    const a = await setup([triage({ route: 'complex' }), bad, bad]);
    const es = await a.say('do something odd');
    expect(a.purposes()).toEqual(['triage', 'planner', 'repair']);
    expect(finalOf(es)).toHaveLength(1);
    expect(finalOf(es)[0]!.message).toMatch(/^I couldn't build a valid plan: /);
    expect(a.w.tasks).toHaveLength(0);
    expect(es.some((e) => e.kind === 'plan')).toBe(false);
  });

  it('5. bulk write waits for confirmation; yes runs with no new planning and no repeated reads; no cancels', async () => {
    const script = [triage({ route: 'complex' }), planner({ type: 'plan', plan: bulkPlan }), summary('Created 5 tasks.')];
    const a = await setup(script);
    const es = await a.say('follow up with everyone');
    const plan = es.find((e) => e.kind === 'plan');
    expect(plan).toMatchObject({ needsConfirmation: true });
    expect(a.w.tasks).toHaveLength(0);
    expect(a.w.searches).toBe(1);
    expect(a.session.pending?.kind).toBe('confirm');
    expect(finalOf(es)).toHaveLength(0);

    const yes = await a.press('yes');
    expect(a.purposes()).toEqual(['triage', 'planner', 'summary']);
    expect(a.w.searches).toBe(1);
    expect(a.w.tasks).toHaveLength(5);
    expect(finalOf(yes)).toHaveLength(1);
    expect(a.session.pending).toBeUndefined();

    const b = await setup([triage({ route: 'complex' }), planner({ type: 'plan', plan: bulkPlan })]);
    await b.say('follow up with everyone');
    const no = await b.press('no');
    expect(finalOf(no)[0]!.message).toBe('Cancelled — nothing was changed.');
    expect(b.w.tasks).toHaveLength(0);
    expect(b.llm.calls).toHaveLength(2);
  });

  it('6. expect:"one" with two matches asks with options; the reply goes to the planner with question and answer', async () => {
    const lookup = (q: string) => [
      { id: 's1', action: 'M01.A01', args: { query: q }, expect: 'one', label: 'Find the contact' },
      { id: 's2', action: 'M02.A01', args: { title: 'Call', contactId: '$s1.items[0].id' }, label: 'Create the task' },
    ];
    const a = await setup([
      triage({ route: 'complex' }), planner({ type: 'plan', plan: { intent: 'call Ana', steps: lookup('Ana') } }),
      triage({ route: 'clarify_reply' }), planner({ type: 'plan', plan: { intent: 'call Ana Ray', steps: lookup('Ana Ray') } }), summary('Created the task for Ana Ray.'),
    ]);
    const es = await a.say('create a call task for Ana');
    const clarify = es.find((e): e is Extract<AgentEvent, { kind: 'clarify' }> => e.kind === 'clarify');
    expect(clarify?.options).toHaveLength(2);
    expect(clarify?.options?.[0]).toBe('Ana Stone · ana.stone@x.io'); // readable fields, no ids (review change)
    expect(a.w.tasks).toHaveLength(0);
    expect(a.session.pending?.kind).toBe('clarify');

    const es2 = await a.say('Ana Ray');
    const planMsg = a.llm.calls[3]!.messages[0]!.content;
    expect(planMsg).toContain(clarify!.question);
    expect(planMsg).toContain('User\'s answer: Ana Ray');
    expect(planMsg).toContain('create a call task for Ana');
    expect(a.w.tasks).toHaveLength(1);
    expect(a.w.tasks[0]!.contactId).toBe('con_2');
    expect(finalOf(es2)).toHaveLength(1);
  });

  it('7. unsupported route: unsupported event, nothing executed', async () => {
    const a = await setup([triage({ route: 'unsupported', answer: 'There is no outside social network integration.' })]);
    const es = await a.say('post this on an outside network');
    const u = es.find((e): e is Extract<AgentEvent, { kind: 'unsupported' }> => e.kind === 'unsupported');
    expect(u?.message).toContain('no outside social');
    expect(u!.nearest.length).toBeGreaterThan(0);
    expect(u!.nearest.length).toBeLessThanOrEqual(3);
    expect(a.llm.calls).toHaveLength(1);
    expect(a.w.log).toHaveLength(0);
    expect(finalOf(es)).toHaveLength(0);
  });

  it('7b. "unsupported" with module hints goes to the planner, which may act or still refuse', async () => {
    const refused = triage({ route: 'unsupported', answer: 'No action for that.', searchQuery: 'create a task', moduleHints: ['M02'] });
    const a = await setup([refused, planner({ type: 'plan', plan: { intent: 'x', steps: [taskStep('s1', 'A')] } })]);
    const es = await a.say('jot this down');
    expect(a.purposes()).toEqual(['triage', 'planner']);
    expect(a.llm.calls[1]!.messages[0]!.content).toContain('M02.A01');
    expect(es.some((e) => e.kind === 'unsupported')).toBe(false);
    expect(a.w.tasks).toHaveLength(1);
    const b = await setup([refused, planner({ type: 'unsupported', reason: 'Truly not possible.', nearest: [] })]);
    const es2 = await b.say('jot this down');
    expect(es2.find((e) => e.kind === 'unsupported')).toMatchObject({ message: 'Truly not possible.' });
    const none = await setup([triage({ route: 'unsupported', moduleHints: [] })]);
    await none.say('post this on an outside network');
    expect(none.purposes()).toEqual(['triage']);
  });

  it('8. follow-up after execution: planner sees the executed plan; $last works; compensating step needs confirmation', async () => {
    const cancel = { intent: 'cancel it', steps: [{ id: 's1', action: 'M02.A02', forEach: '$last.s1.created', args: { taskId: '$item' }, label: 'Cancel the new task' }] };
    const a = await setup([directTask('Call Ana'), triage({ route: 'followup' }), planner({ type: 'plan', plan: cancel })]);
    await a.say('create a task to call Ana');
    const es = await a.say('actually cancel that');
    const msg = a.llm.calls[2]!.messages[0]!.content;
    expect(msg).toContain('EXECUTED plan');
    expect(msg).toContain('"M02.A01"');
    expect(msg).toMatch(/step s1 created 1 records \(tsk_1\)/);
    const plan = es.find((e): e is Extract<AgentEvent, { kind: 'plan' }> => e.kind === 'plan')!;
    expect(plan.needsConfirmation).toBe(true);
    expect(plan.confirmation?.reasons.map((r) => r.reason)).toContain('compensating');
    expect(a.w.tasks[0]!.status).toBe('open');

    await a.press('yes');
    expect(a.w.tasks[0]!.status).toBe('cancelled');
    expect(a.purposes()).toEqual(['triage', 'triage', 'planner']);
  });

  it('9. unexpected exceptions never escape turn()', async () => {
    const boom: ScriptEntry = () => { throw new Error('provider down'); };
    const a = await setup([boom]);
    const es = await a.say('anything');
    expect(es.some((e) => e.kind === 'error')).toBe(true);
    expect(finalOf(es)).toHaveLength(1);

    const b = await setup([directTask('Call Ana'), summary('The task could not be created.')]);
    const original = b.w.tasks.push.bind(b.w.tasks);
    b.w.tasks.push = () => { throw new Error('disk full'); };
    const es2 = await b.say('create a task');
    b.w.tasks.push = original;
    expect(finalOf(es2)).toHaveLength(1);
    expect(finalOf(es2)[0]!.summary.failed).toBe(1);
    expect(b.w.tasks).toHaveLength(0);
  });

  it('10. prompts carry only counts and preview rows, never other record fields', async () => {
    const a = await setup([triage({ route: 'complex' }), planner({ type: 'plan', plan: bulkPlan }), summary('Created 5 tasks.')], { bulkThreshold: 10 });
    await a.say('follow up with everyone');
    const sent = a.llm.calls.map((c) => `${c.system}\n${c.messages.map((m) => m.content).join('\n')}`).join('\n');
    expect(a.purposes()).toContain('summary');
    expect(sent).not.toContain('TAILMARK');
    expect(sent).not.toContain('cy@x.io');
    expect(sent).toContain('count 5');
  });

  it('11. D-20: a follow-up turn offers the last plan\'s actions and its module\'s write actions', async () => {
    const a = await setup([directTask('Call Ana'), triage({ route: 'smalltalk', answer: 'ok' })]);
    await a.say('create a task to call Ana');
    await a.say('hmm');
    const prompt = a.llm.calls[1]!.messages[0]!.content;
    for (const id of ['M02.A01', 'M02.A02', 'M02.A03', 'M02.A04']) expect(prompt).toContain(id);
    const fresh = await setup([triage({ route: 'smalltalk', answer: 'ok' })]);
    await fresh.say('hmm');
    expect(fresh.llm.calls[0]!.messages[0]!.content).not.toContain('M02.A04');
  });
});

describe('follow-up context', () => {
  /** Task creation fails for the second and fourth contact. */
  const failing = (r: Registry): Registry => {
    const create = r.action('M02.A01')!;
    const handler = ((i: { contactId?: string }, ctx: never) => {
      if (i.contactId === 'con_2' || i.contactId === 'con_4') throw new ActionError('INTERNAL', 'gateway down');
      return create.handler(i as never, ctx);
    }) as ActionDef['handler'];
    return { ...r, action: (id) => (id === create.id ? { ...create, handler } : r.action(id)) };
  };

  it('the next planner prompt names the failed items and what the read found, by id only', async () => {
    const a = await setup([
      triage({ route: 'complex' }), planner({ type: 'plan', plan: bulkPlan }), summary('Some tasks failed.'),
      triage({ route: 'followup' }), planner({ type: 'unsupported', reason: 'x', nearest: [] }),
    ], { bulkThreshold: 10 }, failing);
    await a.say('follow up with everyone');
    await a.say('try the ones that did not work');
    const prompt = a.llm.calls[4]!.messages[0]!.content;
    expect(prompt).toContain('step s1 M01.A01: found 5 (con_1, con_2, con_3, con_4, con_5)');
    expect(prompt).toContain('step s2 M02.A01: 3 done (tsk_1, tsk_2, tsk_3), 2 failed (items: con_2, con_4; INTERNAL)');
    expect(prompt).not.toContain('TAILMARK');
  });

  it('a declined plan and the ids it found reach the next planner prompt, and only that one', async () => {
    const refuse = planner({ type: 'unsupported', reason: 'x', nearest: [] });
    const a = await setup([
      triage({ route: 'complex' }), planner({ type: 'plan', plan: bulkPlan }),
      triage({ route: 'complex' }), refuse, triage({ route: 'followup' }), refuse,
    ]);
    await a.say('follow up with everyone');
    await a.press('no');
    await a.say('not like that, do it differently');
    const next = a.llm.calls[3]!.messages[0]!.content;
    expect(next).toContain('DECLINED plan (not executed):\n{"intent":"task per contact"');
    expect(next).toContain('step s1 M01.A01: found 5 (con_1, con_2, con_3, con_4, con_5)');
    expect(next).toContain('M02.A02');
    await a.say('and now');
    expect(a.llm.calls[5]!.messages[0]!.content).not.toContain('DECLINED plan');
    expect(a.session.declined).toBeUndefined();
  });

  it('triage and planner are both told how to read date boundaries, using forms the resolver accepts', () => {
    for (const prompt of [TRIAGE_SYSTEM, PLANNER_SYSTEM]) expect(prompt).toContain('Date boundaries:');
    const rule = PLANNER_SYSTEM.split('\n').find((l) => l.startsWith('Date boundaries:'))!;
    const forms = rule.match(/@[^"]+/g)!;
    expect(forms.length).toBeGreaterThan(0);
    for (const form of forms) expect(isSymbolicDate(form)).toBe(true);
  });

  it('items of a list of plain ids are named by id; other plain strings are never kept', () => {
    const plan: Plan = { intent: 'x', steps: [{ id: 's2', action: 'M02.A02', forEach: '$s1.items[*].ref', args: { taskId: '$item' }, label: 'x' }] };
    const out = stepOutcomes(plan, {
      s1: { stepId: 's1', status: 'done', attempts: 1, ms: 0, handle: toHandle('s1', { items: [{ ref: 'tsk_7' }, { ref: 'ana@x.io' }] }) },
      s2: { stepId: 's2', status: 'failed', attempts: 2, ms: 0, items: [{ key: '0', status: 'failed' }, { key: '1', status: 'failed' }] },
    }, build(makeWorld()), undefined);
    expect(out[0]!.items!.map((i) => i.key)).toEqual(['tsk_7', '#2']);
  });
});

describe('replan (added in review)', () => {
  it('a plan with a replan step stops, the planner revises it once, done reads are not repeated', async () => {
    const first = { intent: 'look then act', steps: [
      { id: 's1', action: 'M01.A01', args: { query: 'bo' }, label: 'Find Bo' },
      { id: 's2', op: 'replan', after: ['s1'], reason: 'need to see who matched', label: 'Check matches' },
    ] };
    const revised = { intent: 'look then act', steps: [
      { id: 's1', action: 'M01.A01', args: { query: 'bo' }, label: 'Find Bo' },
      { id: 's3', action: 'M02.A01', args: { title: 'Call Bo', contactId: '$s1.items[0].id' }, label: 'Task for Bo' },
    ] };
    const { w, say, llm, purposes } = await setup([
      triage({ route: 'complex' }), planner({ type: 'plan', plan: first }), planner({ type: 'plan', plan: revised }), summary('Created a task for Bo.'),
    ]);
    const ev = await say('look up Bo and then make him a task');
    expect(purposes()).toEqual(['triage', 'planner', 'replan', 'summary']);
    expect(llm.calls[2]!.messages.at(-1)!.content).toContain('need to see who matched');
    expect(w.searches).toBe(1); // s1 reused, not re-run
    expect(w.tasks.map((t) => [t.title, t.contactId])).toEqual([['Call Bo', 'con_3']]);
    expect(finalOf(ev)[0]!.message).toBe('Created a task for Bo.');
  });

  it('a new step that reuses the id of an old one is run, not reported done from the old result', async () => {
    const first = { intent: 'look then act', steps: [
      { id: 's1', action: 'M01.A01', args: { query: 'bo' }, label: 'Find Bo' },
      { id: 's2', action: 'M02.A05', args: {}, label: 'List tasks' },
      { id: 's3', op: 'replan', after: ['s1', 's2'], reason: 'need to see who matched', label: 'Check matches' },
    ] };
    const revised = { intent: 'look then act', steps: [...first.steps.slice(0, 2), taskStep('s3', 'Call Bo')] };
    const { w, say } = await setup([
      triage({ route: 'complex' }), planner({ type: 'plan', plan: first }), planner({ type: 'plan', plan: revised }), summary('Created a task.'),
    ]);
    await say('look up Bo and then make him a task');
    expect(w.searches).toBe(1);
    expect(w.tasks.map((t) => t.title)).toEqual(['Call Bo']);
  });

  it('clarify options show readable fields, not ids', async () => {
    const plan = { intent: 'email Ana', steps: [
      { id: 's1', action: 'M01.A01', args: { query: 'ana' }, expect: 'one', label: 'Find Ana' },
      { id: 's2', action: 'M03.A03', args: { to: '{{s1.items[0].email}}', subject: 'Hi' }, label: 'Draft' },
    ] };
    const { say } = await setup([triage({ route: 'complex' }), planner({ type: 'plan', plan })]);
    const ev = await say('draft an email to Ana');
    const c = ev.find((e): e is Extract<AgentEvent, { kind: 'clarify' }> => e.kind === 'clarify')!;
    expect(c.options).toEqual(['Ana Stone · ana.stone@x.io', 'Ana Ray · ana.ray@x.io']); // long notes and ids left out
    for (const o of c.options!) expect(o).not.toMatch(/^con_/);
  });
});

describe('same-plan "created" refs', () => {
  it('are rewritten before validation, with no repair call, and traced', async () => {
    const plan = { intent: 'task then cancel', steps: [taskStep('s1', 'A'), { id: 's2', action: 'M02.A02', args: { taskId: '$s1.created.id' }, label: 'Cancel it' }] };
    const a = await setup([triage({ route: 'complex' }), planner({ type: 'plan', plan }), summary('Done.')], {}, (r) => {
      const create = r.action('M02.A01')!;
      return { ...r, action: (id) => (id === create.id ? { ...create, output: z.object({ id: z.string() }) } : r.action(id)) };
    });
    const es = await a.say('make a task and cancel it');
    expect(a.purposes()).not.toContain('repair');
    expect(a.w.tasks).toEqual([expect.objectContaining({ status: 'cancelled' })]);
    expect(es.flatMap((e) => (e.kind === 'trace' && e.span.name === 'plan.normalized' ? [e.span.attrs?.['refs']] : []))).toEqual([['$s1.created.id → $s1.id']]);
  });
});

describe('need_actions', () => {
  const need = (query: string): ScriptEntry => planner({ type: 'need_actions', query });
  const start = [triage({ route: 'complex' })];
  const junk: ScriptEntry = { text: 'I still lack a tool for that', usage, model: STRONG, durationMs: 1 };

  it('allows two rounds, then runs the plan', async () => {
    const a = await setup([...start, need('create tasks'), need('cancel a task'), planner({ type: 'plan', plan: { intent: 'x', steps: [taskStep('s1', 'A')] } })]);
    await a.say('do the thing');
    expect(a.purposes()).toEqual(['triage', 'planner', 'planner', 'planner']);
    expect(a.w.tasks).toHaveLength(1);
  });

  it('a third request ends as an honest unsupported reply built from the query', async () => {
    const a = await setup([...start, need('create tasks'), need('tag a record'), need('register a contact to an event.')]);
    const es = await a.say('do the thing');
    const u = es.find((e): e is Extract<AgentEvent, { kind: 'unsupported' }> => e.kind === 'unsupported')!;
    expect(u.message).toBe("I can't find an action for this in the platform: register a contact to an event.");
    expect(finalOf(es)).toHaveLength(0);
    expect(a.llm.calls).toHaveLength(4);
  });

  it('an unreadable reply after a request gets one repair, then the same honest reply', async () => {
    const a = await setup([...start, need('tag a record'), junk, junk]);
    const es = await a.say('do the thing');
    expect(a.purposes()).toEqual(['triage', 'planner', 'planner', 'repair']);
    expect(kinds(es)).toEqual(['unsupported']);
    expect(JSON.stringify(es)).not.toContain("couldn't build a valid plan");
  });

  it('a question the planner asked is put to the user', async () => {
    const question: ScriptEntry = { text: 'Which event should the contact be registered to?', usage, model: STRONG, durationMs: 1 };
    const a = await setup([...start, need('register a contact'), question, question]);
    const es = await a.say('do the thing');
    expect(kinds(es)).toEqual(['clarify']);
    expect(a.session.pending).toMatchObject({ kind: 'clarify', question: 'Which event should the contact be registered to?' });
  });
});

describe('a reply to the planner\'s question (D-59)', () => {
  it('keeps the candidates the planner had, so a short answer does not lose actions the request needed', async () => {
    const a = await setup([
      triage({ route: 'complex' }), planner({ type: 'need_actions', query: 'send an email' }),
      planner({ type: 'clarify', question: 'Which subject?', missing: ['subject'] }),
      triage({ route: 'clarify_reply' }), planner({ type: 'clarify', question: 'And the recipient?', missing: ['to'] }),
    ]);
    await a.say('do the thing');
    expect(a.session.pending?.kind).toBe('clarify');
    await a.say('the usual one');
    const second = a.llm.calls[4]!.messages[0]!.content;
    expect(second).toContain('Send email'); // found by the first turn's need_actions request
    // the second turn's own search would not have found it
    const own = await (await createRetriever({ registry: build(makeWorld()), embedder: null })).retrieve('do the thing\nthe usual one\ntasks', { k: 20 });
    expect(own.map((h) => h.id)).not.toContain('M03.A02');
  });
});

describe('what the assistant can do', () => {
  it('triage sees every module, so a capability question is not answered from a handful of candidates', async () => {
    const a = await setup([triage({ route: 'smalltalk', answer: 'I cover contacts, tasks and email.' })]);
    await a.say('what can you do?');
    const system = a.llm.calls[0]!.system;
    expect(system).toMatch(/PLATFORM MODULES \(3, \d+ actions in all\)/);
    for (const m of ['Contacts', 'Tasks', 'Email']) expect(system).toContain(`- ${m}: `);
  });
});

describe('default config prompts', () => {
  // Snapshot taken before the experimental switches existed: with every switch off, requests stay byte-identical.
  it('renders the same triage, planner, repair and summary requests', async () => {
    const list = { intent: 'contacts', steps: [{ id: 's1', action: 'M01.A01', args: {}, label: 'All contacts' }] };
    const a = await setup([
      triage({ route: 'complex' }), planner({ type: 'plan', plan: { intent: 'bad', steps: [{ id: 's1', action: 'M09.A09', args: {}, label: 'x' }] } }),
      planner({ type: 'plan', plan: bulkPlan }), summary('Created 5 tasks.'),
      triage({ route: 'followup' }), planner({ type: 'plan', plan: list }), summary('There are 5 contacts.'),
    ], { bulkThreshold: 10 });
    await a.say('follow up with everyone');
    await a.say('now show me the contacts');
    // one hash per request over everything the provider is sent
    expect(a.llm.calls.map(({ purpose, model, system, messages, maxTokens, outputSchema }) =>
      `${purpose} ${createHash('sha256').update(JSON.stringify({ model, system, messages, maxTokens, outputSchema })).digest('hex').slice(0, 16)}`)).toMatchInlineSnapshot(`
        [
          "triage 086871733d45f461",
          "planner ccde098a3d5018a3",
          "repair 3580bdb174a64384",
          "summary 28a2d8b1e3d00ce8",
          "triage fb1fdfbb7f80a1f3",
          "planner 9d9b06b2211f7cb0",
          "summary 348825dc3b4f0190",
        ]
      `);
  });
});

describe('smallPrompt', () => {
  it('renders compact cards and uses the smaller k for the planner only', async () => {
    const run = async (config: Parameters<typeof setup>[1]) => {
      const a = await setup([triage({ route: 'complex' }), planner({ type: 'plan', plan: bulkPlan }), summary('Done.')], { bulkThreshold: 10, ...config });
      const es = await a.say('follow up with everyone');
      const retrieved = es.flatMap((e) => (e.kind === 'trace' && e.span.kind === 'retrieval' ? [e.span.attrs?.['k']] : []));
      return { triage: a.llm.calls[0]!, planner: a.llm.calls[1]!, retrieved };
    };
    const off = await run({});
    const on = await run({ smallPrompt: true, smallPlannerK: 4 });
    expect(off.retrieved).toEqual([8, 20]);
    expect(on.retrieved).toEqual([8, 4]);
    expect(on.triage.messages).toEqual(off.triage.messages);
    expect(on.planner.system.startsWith(PLANNER_SYSTEM)).toBe(true);
    const user = on.planner.messages[0]!.content as string;
    expect(user).toContain('args: taskId: string, dueDate: string');
    expect(user).not.toContain('"properties"');
    expect((await run({ smallPrompt: true })).retrieved).toEqual([8, 15]);
  });
});

describe('multi-part requests (D-56)', () => {
  it('give the planner MULTI_PART_K candidates when the request has MULTI_PART_CLAUSES parts or more', async () => {
    const run = async (text: string) => {
      const a = await setup([triage({ route: 'complex' }), planner({ type: 'plan', plan: bulkPlan }), summary('Done.')], { bulkThreshold: 10, smallPrompt: true });
      const es = await a.say(text);
      return es.flatMap((e) => (e.kind === 'trace' && e.span.kind === 'retrieval' ? [e.span.attrs?.['k']] : []));
    };
    expect(await run('follow up with everyone')).toEqual([8, SMALL_PLANNER_K]);
    expect(await run('find Ana, email her the quote, book a call next week and add a note on her record')).toEqual([8, MULTI_PART_K]);
  });
});

describe('readTemplates', () => {
  const list = { intent: 'contacts', steps: [{ id: 's1', action: 'M01.A01', args: {}, label: 'All contacts' }] };

  it('answers a list read without the summary call; off, the summary is called', async () => {
    const on = await setup([triage({ route: 'complex' }), planner({ type: 'plan', plan: { ...list, answer: 'list' } })], { readTemplates: true });
    const es = await on.say('show me the contacts');
    expect(on.purposes()).toEqual(['triage', 'planner']);
    expect(finalOf(es)[0]!.message).toBe('5 contacts: Ana Stone, Ana Ray, Bo Lee, Cy Tan, Di Park.');
    expect(on.session.turnSummaries[0]).toContain('5 contacts. First 3: Ana Stone, Ana Ray, Bo Lee.');
    expect(on.session.turnSummaries[0]).not.toContain('Cy Tan');
    const off = await setup([triage({ route: 'complex' }), planner({ type: 'plan', plan: list }), summary('There are 5 contacts.')]);
    await off.say('show me the contacts');
    expect(off.purposes()).toEqual(['triage', 'planner', 'summary']);
  });
});

describe('readTemplates answer kind', () => {
  const list = { intent: 'contacts', steps: [{ id: 's1', action: 'M01.A01', args: {}, label: 'All contacts' }] };
  const run = async (answer: string | undefined, config: Parameters<typeof setup>[1] = { readTemplates: true }) => {
    const a = await setup([triage({ route: 'complex' }), planner({ type: 'plan', plan: { ...list, ...(answer ? { answer } : {}) } }), summary('There are 5 contacts.')], config);
    await a.say('show me the contacts');
    return { purposes: a.purposes(), planner: a.llm.calls[1]! };
  };

  it.each(['count', 'list'])('"%s" uses the template', async (answer) => {
    expect((await run(answer)).purposes).toEqual(['triage', 'planner']);
  });

  it.each(['text', undefined, 'total'])('"%s" keeps the summary call', async (answer) => {
    expect((await run(answer)).purposes).toEqual(['triage', 'planner', 'summary']);
  });

  it('asks for the kind, in prompt and schema, only with the switch on', async () => {
    const on = await run('list');
    const off = await run('list', {});
    expect(off.purposes).toEqual(['triage', 'planner', 'summary']);
    expect(on.planner.system).toBe(`${PLANNER_SYSTEM}\n\n${ANSWER_KIND_NOTE}`);
    expect(off.planner.system).toBe(PLANNER_SYSTEM);
    expect(JSON.stringify(on.planner.outputSchema)).toContain('"answer":{"type":"string","enum":["count","list","text"]}');
    expect(JSON.stringify(off.planner.outputSchema)).not.toContain('"answer"');
  });
});

describe('leanPlan', () => {
  it('accepts a plan without labels and shows built ones', async () => {
    const plan = { intent: 'task', steps: [{ id: 's1', action: 'M02.A01', args: { title: 'Call Ana' } }] };
    const a = await setup([triage({ route: 'complex' }), planner({ type: 'plan', plan })], { leanPlan: true });
    const es = await a.say('add a task');
    expect(a.llm.calls[1]!.system).not.toContain('"label":');
    expect(a.llm.calls[0]!.system.startsWith(TRIAGE_SYSTEM)).toBe(true); // lean plans leave triage's instructions alone; the module directory follows them
    const step = es.find((e) => e.kind === 'step');
    expect(step?.kind === 'step' && step.label).toBe('Create task · Call Ana');
    expect(finalOf(es)[0]!.message).toBe('Create task · Call Ana: done. tsk_1 (Call Ana)');
  });
});
