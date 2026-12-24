/** The composition root on the real catalog and seeded store, with a scripted model (no key, no network). */
import { describe, expect, it } from 'vitest';
import { ActionError, createScriptedClient, validatePlan, type Plan, type Registry, type AgentEvent, type LlmResponse, type ScriptEntry } from '@askai/core';
import { createRegistry, withFaults } from '@askai/catalog';
import { createSeededStore, type AuditEntry } from '@askai/store';
import { DEFAULT_AGENT_CONFIG, changesFrom, createCatalogRetriever, createChangeRecorder, createRuntime } from './runtime.ts';

const usage = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 };
const resp = (json: unknown): LlmResponse => ({ text: JSON.stringify(json), json, usage, model: 'claude-haiku-5-5', durationMs: 1 });
const retriever = createCatalogRetriever('none');

async function runtime(script: ScriptEntry[]) {
  const llm = createScriptedClient(script);
  const rt = await createRuntime({ llm, retriever: await retriever });
  const session = rt.newSession('t');
  const events: AgentEvent[] = [];
  const send = async (input: Parameters<typeof rt.turn>[1]): Promise<AgentEvent[]> => {
    const from = events.length;
    await rt.turn(session, input, (e) => events.push(e));
    return events.slice(from).filter((e) => e.kind !== 'trace');
  };
  return { rt, llm, session, send };
}

// The brief's complex example as a plan over real action ids (what a good planner returns).
const quietLeadsPlan = {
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

describe('createRuntime', () => {
  it('runs the complex example end to end: plan → confirm card → execute → exact store changes', async () => {
    const { rt, llm, session, send } = await runtime([
      resp({ route: 'complex', searchQuery: 'leads no reply appointments reps tasks' }),
      resp({ type: 'plan', plan: quietLeadsPlan }),
      { text: 'Assigned 10 quiet leads and created 10 follow-up tasks.', usage, model: 'claude-haiku-5-5', durationMs: 1 },
    ]);
    const before = { tasks: rt.store.c('tasks').all().length, outbox: rt.store.outbox.all().length };

    const first = await send({ text: 'quiet leads from last week: hand them out and make follow-ups' });
    const plan = first.find((e) => e.kind === 'plan');
    expect(plan?.kind === 'plan' && plan.needsConfirmation).toBe(true); // 10 writes > bulk threshold
    expect(rt.store.c('tasks').all()).toHaveLength(before.tasks); // nothing written before "yes"

    const done = await send({ confirm: { planId: (session.pending as { planId: string }).planId, decision: 'yes' } });
    const final = done.find((e) => e.kind === 'final');
    expect(final?.kind === 'final' && final.summary.failed).toBe(0);

    const tasks = rt.store.c('tasks').all().filter((t) => t.relatedEntity?.entity === 'leads');
    expect(tasks).toHaveLength(10);
    const reps = new Set(['usr_0005', 'usr_0006', 'usr_0007']);
    expect(tasks.every((t) => reps.has(t.ownerId ?? ''))).toBe(true);
    const per = [...reps].map((r) => tasks.filter((t) => t.ownerId === r).length);
    expect(Math.max(...per) - Math.min(...per)).toBeLessThanOrEqual(1);
    expect(tasks.every((t) => t.title.startsWith('Follow up with ') && t.title.length > 'Follow up with '.length)).toBe(true);
    expect(rt.store.outbox.all()).toHaveLength(before.outbox); // no messages sent
    expect(llm.calls.map((c) => c.purpose)).toEqual(['triage', 'planner', 'summary']);
    // the ledger recorded the writes through the audit-log recorder
    expect(session.ledger.flatMap((l) => l.created).filter((c) => c.entity === 'tasks')).toHaveLength(10);
  });

  it('acts as the seeded admin', async () => {
    const { rt } = await runtime([]);
    const admin = rt.store.c('users').all().find((u) => u.name === 'Priya Admin');
    expect(admin?.role).toBe('admin');
  });
});

describe('plan validation on the real catalog (D-28/D-29)', () => {
  const reg = createRegistry() as unknown as Registry;
  it('accepts the complex example and rejects a misspelt lead field before anything runs', () => {
    expect(validatePlan(quietLeadsPlan as Plan, reg).errors).toEqual([]);
    const typo = JSON.parse(JSON.stringify(quietLeadsPlan).replace('{{item.contactName}}', '{{item.contactNmae}}')) as Plan;
    const errs = validatePlan(typo, reg).errors;
    expect(errs.map((e) => `${e.stepId}:${e.code}`)).toEqual(['s8:UNKNOWN_FIELD']);
    expect(errs[0]!.message).toContain('contactName');
  });
});

describe('wrong-entity ids (D-43)', () => {
  const reg = createRegistry() as unknown as Registry;
  it('the validator rejects a literal id that is not one of the action entity\'s ids (an invoice number as an id)', () => {
    const plan = { intent: 'void', steps: [{ id: 's1', action: 'M28.A09', args: { id: 'INV-1035' }, label: 'Void the invoice' }] } as Plan;
    expect(validatePlan(plan, reg).errors.map((e) => e.code)).toEqual(['WRONG_ID']);
  });

  it('checks <name>Id arguments too, and rejects placeholders and unparseable refs', () => {
    const errors = (action: string, args: Record<string, unknown>): string[] =>
      validatePlan({ intent: 'x', steps: [{ id: 's1', action, args, label: 'x' }] } as Plan, reg).errors.map((e) => e.code).filter((c) => c !== 'MISSING_ARG');
    expect(errors('M43.A05', { communityId: '<community id for Acme Insiders>' })).toEqual(['WRONG_ID']);
    expect(errors('M43.A05', { communityId: 'con_0001' })).toEqual(['WRONG_ID']);
    expect(errors('M43.A05', { communityId: 'com_acme' })).toEqual(['WRONG_ID']);
    expect(errors('M43.A05', { communityId: 'com_0001' })).toEqual([]);
    expect(errors('M23.A02', { id: '$booking_page_id' })).toEqual(['BAD_REF']);
    expect(errors('M06.A01', { title: '$500 follow up', contactId: 'con_0001', ownerId: '<owner id>', relatedEntity: { entity: 'leads', id: 'con_0001' } })).toEqual(['WRONG_ID', 'WRONG_ID']);
  });

  it('the validator rejects a step that leaves out a required argument (D-47)', () => {
    const plan = { intent: 'book', steps: [{ id: 's1', action: 'M21.A01', args: {}, label: 'Book' }] } as Plan;
    const errs = validatePlan(plan, reg).errors;
    expect(errs.map((e) => e.code)).toEqual(['MISSING_ARG']);
    expect(errs[0]!.message).toContain('"contactId"');
  });

  it('a fast-path plan that passes a contact id to an appointment action is caught in the preview and re-planned', async () => {
    const lookup = { id: 's1', action: 'M01.A03', args: { query: 'Cordell Murphy', limit: 5 }, expect: 'one', label: 'Find Cordell Murphy' };
    const wrong = { intent: 'move call', steps: [lookup, { id: 's2', action: 'M21.A04', args: { id: '$s1.items[0].id', startAt: '@tomorrow 15:00' }, label: 'Reschedule' }] };
    const right = { intent: 'move call', steps: [
      lookup,
      { id: 's2', action: 'M21.A03', args: { contactIds: ['$s1.items[0].id'], statuses: ['booked'], limit: 10 }, expect: 'one', label: 'Find his booked call' },
      { id: 's3', action: 'M21.A04', args: { id: '$s2.items[0].id', startAt: '@tomorrow 15:00' }, label: 'Reschedule' },
    ] };
    const { rt, llm, send } = await runtime([
      resp({ route: 'direct', searchQuery: 'find contact; reschedule appointment', plan: wrong }),
      resp({ type: 'plan', plan: right }),
    ]);
    await send({ text: "move Cordell Murphy's call to tomorrow 3pm" });
    expect(llm.calls.map((c) => c.purpose)).toEqual(['triage', 'planner']);
    expect(rt.store.c('appointments').require('apt_0003').startAt).toBe('2026-12-18T09:30:00.000Z'); // 15:00 IST
  });
});

describe('changesFrom', () => {
  it('maps audit entries to ledger changes; outbox inserts are also external effects', () => {
    const e = (op: AuditEntry['op'], entity: string, id: string, after: unknown = {}, before: unknown = null): AuditEntry => ({ at: 't', op, entity, id, before, after });
    const c = changesFrom([
      e('insert', 'tasks', 'tsk_1'),
      e('update', 'leads', 'led_1', { ownerId: 'u2' }, { ownerId: 'u1' }),
      e('delete', 'notes', 'not_1', null, { body: 'x' }),
      e('insert', 'outbox', 'obx_1', { channel: 'email' }),
    ]);
    expect(c.created).toEqual([{ entity: 'tasks', id: 'tsk_1' }, { entity: 'outbox', id: 'obx_1' }]);
    expect(c.updated).toEqual([{ entity: 'leads', id: 'led_1', before: { ownerId: 'u1' }, after: { ownerId: 'u2' } }]);
    expect(c.deleted).toEqual([{ entity: 'notes', id: 'not_1', before: { body: 'x' } }]);
    expect(c.external).toEqual([{ channel: 'email', id: 'obx_1' }]);
  });
});

describe('withFaults', () => {
  it('fails the first N calls with a typed, correctly-retryable error, then runs the real handler', async () => {
    const reg = withFaults(createRegistry(), [{ action: 'M49.A09', mode: 'timeout', times: 2 }, { action: 'M06.A01', mode: 'error', times: 1 }]);
    const { rt } = await runtime([]);
    const ctx = { store: rt.store, clock: rt.store.clock, actor: { userId: 'u', name: 'n', role: 'admin' } };
    const call = async (id: 'M49.A09' | 'M06.A01', input: unknown) => {
      try { return await reg.action(id)!.handler(reg.action(id)!.input.parse(input), ctx); } catch (e) { return e; }
    };
    const a = await call('M49.A09', { teamId: 'tem_0001' });
    expect(a).toBeInstanceOf(ActionError);
    expect((a as ActionError).code).toBe('TIMEOUT');
    expect((a as ActionError).retryable).toBe(true);
    expect(await call('M49.A09', { teamId: 'tem_0001' })).toBeInstanceOf(ActionError);
    expect((await call('M49.A09', { teamId: 'tem_0001' }) as { items: unknown[] }).items.length).toBeGreaterThan(0);
    const b = await call('M06.A01', { title: 'x' });
    expect((b as ActionError).code).toBe('INTERNAL');
    expect((b as ActionError).retryable).toBe(false);
    // unfaulted actions are the same object
    expect(reg.action('M01.A01')).toBe(createRegistry().action('M01.A01') ?? reg.action('M01.A01'));
  });
});

describe('idempotency keys across sessions', () => {
  it('two sessions creating in turn 1, step s1, on one store get two distinct records', async () => {
    const make = (title: string): ScriptEntry[] => [
      resp({ route: 'complex', searchQuery: 'create a task' }),
      resp({ type: 'plan', plan: { intent: title, steps: [{ id: 's1', action: 'M06.A01', args: { title }, label: 'Create the task' }] } }),
    ];
    const rt = await createRuntime({ llm: createScriptedClient([...make('First session task'), ...make('Second session task')]), retriever: await retriever });
    const before = rt.store.c('tasks').all().length;
    const created: string[] = [];
    for (const [id, title] of [['session-a', 'First session task'], ['session-b', 'Second session task']] as const) {
      const session = rt.newSession(id);
      await rt.turn(session, { text: `add a task: ${title}` }, () => undefined);
      created.push(...session.ledger.flatMap((e) => e.created.map((c) => c.id)));
    }
    expect(rt.store.c('tasks').all()).toHaveLength(before + 2);
    expect(new Set(created).size).toBe(2);
    expect(rt.store.c('tasks').all().slice(-2).map((t) => t.title)).toEqual(['First session task', 'Second session task']);
  });
});

describe('createChangeRecorder', () => {
  it('gives each of two concurrent writes only its own changes, also after a failed one', async () => {
    const store = createSeededStore();
    const record = createChangeRecorder(store);
    const tick = () => new Promise((res) => setTimeout(res, 5));
    const add = (name: string) => async (): Promise<string[]> => {
      const first = store.c('tags').insert({ name: `${name}-1`, color: 'red' });
      await tick();
      const second = store.c('tags').insert({ name: `${name}-2`, color: 'red' });
      return [first.id, second.id];
    };
    const failed = record(async () => { await tick(); throw new Error('boom'); });
    const [a, b] = await Promise.all([record(add('a')), record(add('b')), expect(failed).rejects.toThrow('boom')]);
    expect(a.changes.created.map((c) => c.id)).toEqual(a.value);
    expect(b.changes.created.map((c) => c.id)).toEqual(b.value);
    expect(a.value).not.toEqual(b.value);
  });
});

describe('lists longer than one page', () => {
  const MATCHES = 1200;

  it('counts every match, confirms the full number and writes to all of them', async () => {
    const plan = { intent: 'reassign the contacts of one city', steps: [
      { id: 's1', action: 'M01.A03', args: { cities: ['Bulkville'] }, label: 'Find the contacts' },
      { id: 's2', action: 'M01.A07', forEach: '$s1', args: { id: '$item.id', ownerId: 'usr_0005' }, label: 'Assign each contact' },
    ] };
    const { rt, session, send } = await runtime([
      resp({ route: 'complex', searchQuery: 'search contacts assign contact owner' }),
      resp({ type: 'plan', plan }),
      { text: 'Assigned the contacts.', usage, model: 'claude-haiku-5-5', durationMs: 1 },
    ]);
    const contacts = rt.store.c('contacts');
    const template = contacts.all()[0]!;
    for (let i = 0; i < MATCHES; i++) {
      contacts.insert({ ...template, id: `con_bulk_${i}`, firstName: `Bulk${i}`, email: `bulk${i}@example.com`, city: 'Bulkville', ownerId: null, archived: false, mergedIntoId: null });
    }

    const first = await send({ text: 'give every Bulkville contact to the first rep' });
    const card = first.find((e) => e.kind === 'plan');
    expect(card?.kind === 'plan' && card.confirmation?.preview[0]).toMatchObject({ count: MATCHES, label: 'Assign each contact' });
    const pending = session.pending as { planId: string; readResults: Record<string, { count: number; total?: number }> };
    expect(pending.readResults.s1).toMatchObject({ count: MATCHES });

    await send({ confirm: { planId: pending.planId, decision: 'yes' } });
    const mine = contacts.all().filter((c) => c.city === 'Bulkville');
    expect(mine).toHaveLength(MATCHES);
    expect(mine.filter((c) => c.ownerId === 'usr_0005')).toHaveLength(MATCHES);
  });
});

describe('DEFAULT_AGENT_CONFIG (D-54)', () => {
  it('turns on the compact planner prompt and nothing else', () => {
    expect(DEFAULT_AGENT_CONFIG).toEqual({ smallPrompt: true });
  });
});
