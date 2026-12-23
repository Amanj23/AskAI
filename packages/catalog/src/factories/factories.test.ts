/**
 * Contract tests for handler factories (C2.2). Written first; the implementation must satisfy them.
 * Factories turn a declarative spec into a full ActionDef (see packages/core/src/types.ts).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { z } from 'zod';
import { ActionError, type ActionDef, type HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';
import {
  getAction, searchAction, createAction, patchAction, transitionAction, archiveAction,
  eq, inList, gte, lte, contains, derived, customAction, assertRef, emitExternal, defineModule,
} from './index.ts';

let store: Store;
let ctx: HandlerContext<Store>;

beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});

/** Run an action the way the executor will: parse input, then call the handler. */
async function run<I, O>(def: ActionDef<I, O, Store>, raw: unknown, c: HandlerContext<Store> = ctx): Promise<O> {
  return def.handler(def.input.parse(raw), c);
}
async function expectCode(p: Promise<unknown>, code: string): Promise<void> {
  await expect(p).rejects.toBeInstanceOf(ActionError);
  await expect(p).rejects.toMatchObject({ code });
}

const meta = (id: `M${number}.A${number}`, name: string) => ({ id, name, description: `${name} (test)`, synonyms: [] });

describe('getAction', () => {
  const getTask = getAction({ ...meta('M06.A02', 'Get task details'), entity: 'tasks' });

  it('produces a read-only, idempotent ActionDef with correct metadata', () => {
    expect(getTask).toMatchObject({ id: 'M06.A02', moduleId: 'M06', kind: 'get', risk: 'read', entity: 'tasks', idempotent: true });
    expect(getTask.key).toBe('get_task_details');
  });

  it('returns the record', async () => {
    const t = store.c('tasks').all()[0]!;
    const out = await run(getTask, { id: t.id });
    expect(out).toMatchObject({ id: t.id, title: t.title });
  });

  it('throws NOT_FOUND for an unknown id', async () => {
    await expectCode(run(getTask, { id: 'tsk_9999' }), 'NOT_FOUND');
  });

  it('rejects input without an id at the schema level', () => {
    expect(getTask.input.safeParse({}).success).toBe(false);
  });
});

describe('searchAction', () => {
  const searchTasks = searchAction({
    ...meta('M06.A03', 'Search tasks'),
    entity: 'tasks',
    textFields: ['title', 'description'],
    filters: {
      status: eq('status', z.enum(['open', 'completed', 'cancelled'])),
      ownerIds: inList('ownerId', z.array(z.string())),
      dueBefore: lte('dueAt', z.string()),
      dueAfter: gte('dueAt', z.string()),
      titleContains: contains('title', z.string()),
    },
  });

  it('is a read action returning { items, total }', async () => {
    expect(searchTasks).toMatchObject({ kind: 'search', risk: 'read', idempotent: true });
    const out = await run(searchTasks, {});
    expect(out.total).toBe(store.c('tasks').count());
    expect(out.items.length).toBe(25); // default limit
  });

  it('applies equality, list and range filters together (AND)', async () => {
    const owner = store.c('tasks').all().find((t) => t.ownerId)!.ownerId!;
    const out = await run(searchTasks, { status: 'open', ownerIds: [owner], limit: 200 });
    const expected = store.c('tasks').find((t) => t.status === 'open' && t.ownerId === owner);
    expect(out.total).toBe(expected.length);
    expect(out.items.every((t) => t.status === 'open' && t.ownerId === owner)).toBe(true);
  });

  it('applies date range filters', async () => {
    const out = await run(searchTasks, { dueAfter: '2026-12-17T00:00:00+05:30', dueBefore: '2026-12-31T23:59:59+05:30', limit: 200 });
    for (const t of out.items) {
      expect(t.dueAt).not.toBeNull();
      expect(Date.parse(t.dueAt!)).toBeGreaterThanOrEqual(Date.parse('2026-12-17T00:00:00+05:30'));
      expect(Date.parse(t.dueAt!)).toBeLessThanOrEqual(Date.parse('2026-12-31T23:59:59+05:30'));
    }
  });

  it('free-text query matches any text field, case-insensitively', async () => {
    const t = store.c('tasks').all()[3]!;
    const word = t.title.split(' ')[0]!.toUpperCase();
    const out = await run(searchTasks, { query: word, limit: 200 });
    expect(out.items.some((x) => x.id === t.id)).toBe(true);
    expect(out.items.every((x) => `${x.title} ${x.description}`.toLowerCase().includes(word.toLowerCase()))).toBe(true);
  });

  it('paginates with limit/offset and caps limit at 200', async () => {
    const a = await run(searchTasks, { limit: 10, offset: 0 });
    const b = await run(searchTasks, { limit: 10, offset: 10 });
    expect(a.items.map((x) => x.id)).not.toEqual(b.items.map((x) => x.id));
    expect(searchTasks.input.safeParse({ limit: 500 }).success).toBe(false);
  });

  it('excludes archived records unless includeArchived is true', async () => {
    const searchContacts = searchAction({ ...meta('M01.A03', 'Search contacts'), entity: 'contacts', textFields: ['firstName', 'lastName', 'email'], filters: {} });
    const c = store.c('contacts').all()[0]!;
    store.c('contacts').update(c.id, { archived: true });
    const without = await run(searchContacts, { limit: 200, offset: 0 });
    const all = await run(searchContacts, { limit: 200, offset: 0, includeArchived: true });
    expect(without.total).toBe(all.total - store.c('contacts').count((x) => x.archived));
  });

  it('results are deterministic (stable order)', async () => {
    const a = await run(searchTasks, { status: 'open', limit: 50 });
    const b = await run(searchTasks, { status: 'open', limit: 50 });
    expect(a.items.map((x) => x.id)).toEqual(b.items.map((x) => x.id));
  });
});

describe('createAction', () => {
  const createTask = createAction({
    ...meta('M06.A01', 'Create task'),
    entity: 'tasks',
    input: z.object({
      title: z.string().min(1),
      ownerId: z.string().optional(),
      contactId: z.string().optional(),
      dueAt: z.string().optional(),
    }),
    refs: { ownerId: 'users', contactId: 'contacts' },
    build: (input) => ({
      title: input.title, description: '', contactId: input.contactId ?? null, relatedEntity: null,
      ownerId: input.ownerId ?? null, dueAt: input.dueAt ?? null, priority: 'medium' as const,
      status: 'open' as const, completedAt: null,
    }),
  });

  it('is a write action and inserts a validated record', async () => {
    expect(createTask).toMatchObject({ kind: 'create', risk: 'write', idempotent: true });
    const before = store.c('tasks').count();
    const out = await run(createTask, { title: 'Call Sarah', ownerId: 'usr_0004' });
    expect(store.c('tasks').count()).toBe(before + 1);
    expect(store.c('tasks').get(out.id)).toMatchObject({ title: 'Call Sarah', ownerId: 'usr_0004', status: 'open' });
    expect(out.createdAt).toBe(store.clock.now().toISOString());
  });

  it('validates declared references (NOT_FOUND for a missing owner)', async () => {
    await expectCode(run(createTask, { title: 'x', ownerId: 'usr_9999' }), 'NOT_FOUND');
  });

  it('is idempotent with the same idempotency key (no duplicate)', async () => {
    const c2 = { ...ctx, idempotencyKey: 't1:s8:lead_0001' };
    const before = store.c('tasks').count();
    const a = await run(createTask, { title: 'Follow up' }, c2);
    const b = await run(createTask, { title: 'Follow up' }, c2);
    expect(a.id).toBe(b.id);
    expect(store.c('tasks').count()).toBe(before + 1);
  });

  it('creates distinct records without a key', async () => {
    const a = await run(createTask, { title: 'A' });
    const b = await run(createTask, { title: 'A' });
    expect(a.id).not.toBe(b.id);
  });
});

describe('patchAction', () => {
  const setDue = patchAction({
    ...meta('M06.A06', 'Set task due date'),
    entity: 'tasks',
    input: z.object({ id: z.string(), dueAt: z.string() }),
    apply: (_rec, input) => ({ dueAt: input.dueAt }),
  });
  const assignOwner = patchAction({
    ...meta('M06.A05', 'Assign task owner'),
    kind: 'link',
    entity: 'tasks',
    input: z.object({ id: z.string(), ownerId: z.string() }),
    refs: { ownerId: 'users' },
    apply: (_rec, input) => ({ ownerId: input.ownerId }),
    guard: (rec) => { if (rec.status !== 'open') throw new ActionError('GUARD_FAILED', 'Only open tasks can be reassigned'); },
  });

  it('updates only the patched fields and records an audit entry', async () => {
    const t = store.c('tasks').find((x) => x.status === 'open')[0]!;
    const auditBefore = store.audit.length;
    const out = await run(setDue, { id: t.id, dueAt: '2026-12-18T18:00:00+05:30' });
    expect(out).toMatchObject({ id: t.id, title: t.title, dueAt: '2026-12-18T18:00:00+05:30' });
    expect(store.audit.length).toBe(auditBefore + 1);
    expect(store.audit.at(-1)).toMatchObject({ entity: 'tasks', id: t.id, op: 'update' });
  });

  it('allows overriding kind (link) and validates refs', async () => {
    expect(assignOwner.kind).toBe('link');
    const t = store.c('tasks').find((x) => x.status === 'open')[0]!;
    await expectCode(run(assignOwner, { id: t.id, ownerId: 'usr_9999' }), 'NOT_FOUND');
  });

  it('runs the guard before writing and leaves state unchanged on failure', async () => {
    const t = store.c('tasks').find((x) => x.status === 'completed')[0]!;
    const hash = store.hash();
    await expectCode(run(assignOwner, { id: t.id, ownerId: 'usr_0004' }), 'GUARD_FAILED');
    expect(store.hash()).toBe(hash);
  });

  it('refuses to patch an archived record', async () => {
    const setCity = patchAction({
      ...meta('M01.A04', 'Update contact details'), entity: 'contacts',
      input: z.object({ id: z.string(), city: z.string() }), apply: (_r, i) => ({ city: i.city }),
    });
    const c = store.c('contacts').all()[0]!;
    store.c('contacts').update(c.id, { archived: true });
    await expectCode(run(setCity, { id: c.id, city: 'Pune' }), 'GUARD_FAILED');
  });
});

describe('transitionAction', () => {
  const sm = { draft: ['issued', 'void'], issued: ['paid', 'void'], paid: [], void: [] };
  const voidInvoice = transitionAction({
    ...meta('M28.A09', 'Void unpaid invoice'),
    entity: 'invoices', to: 'void', stateMachine: sm, risk: 'destructive',
    guard: (inv) => { if (inv.amountPaid > 0) throw new ActionError('GUARD_FAILED', 'Invoice has payments'); },
    extra: (_inv, _input, c) => ({ voidedAt: c.clock.now().toISOString() }),
  });
  const completeTask = transitionAction({
    ...meta('M06.A08', 'Mark task complete'), entity: 'tasks', to: 'completed', from: ['open'],
    extra: (_t, _i, c) => ({ completedAt: c.clock.now().toISOString() }),
  });

  it('moves state and applies extra fields', async () => {
    const inv = store.c('invoices').find((i) => i.status === 'issued' && i.amountPaid === 0)[0]!;
    const out = await run(voidInvoice, { id: inv.id });
    expect(out).toMatchObject({ status: 'void', voidedAt: store.clock.now().toISOString() });
    expect(voidInvoice).toMatchObject({ kind: 'transition', risk: 'destructive' });
  });

  it('enforces the guard (GUARD_FAILED) without changing state', async () => {
    const inv = store.c('invoices').find((i) => i.status === 'issued' && i.amountPaid > 0)[0]!;
    const hash = store.hash();
    await expectCode(run(voidInvoice, { id: inv.id }), 'GUARD_FAILED');
    expect(store.hash()).toBe(hash);
  });

  it('rejects transitions the state machine forbids (INVALID_TRANSITION)', async () => {
    const inv = store.c('invoices').find((i) => i.status === 'paid')[0]!;
    await expectCode(run(voidInvoice, { id: inv.id }), 'INVALID_TRANSITION');
  });

  it('returns CONFLICT when already in the target state', async () => {
    const inv = store.c('invoices').find((i) => i.status === 'void')[0]!;
    await expectCode(run(voidInvoice, { id: inv.id }), 'CONFLICT');
  });

  it('supports an explicit from-list instead of a state machine', async () => {
    const t = store.c('tasks').find((x) => x.status === 'cancelled')[0]!;
    await expectCode(run(completeTask, { id: t.id }), 'INVALID_TRANSITION');
    const open = store.c('tasks').find((x) => x.status === 'open')[0]!;
    expect(await run(completeTask, { id: open.id })).toMatchObject({ status: 'completed' });
  });
});

describe('archiveAction', () => {
  const archiveContact = archiveAction({ ...meta('M01.A05', 'Archive contact'), entity: 'contacts' });

  it('sets archived=true, is destructive, CONFLICT if already archived', async () => {
    expect(archiveContact).toMatchObject({ kind: 'transition', risk: 'destructive' });
    const c = store.c('contacts').find((x) => !x.archived)[0]!;
    expect(await run(archiveContact, { id: c.id })).toMatchObject({ archived: true });
    await expectCode(run(archiveContact, { id: c.id }), 'CONFLICT');
  });
});

describe('helpers', () => {
  it('assertRef throws NOT_FOUND for missing records and returns existing ones', () => {
    expect(() => assertRef(store, 'users', 'usr_9999')).toThrow(ActionError);
    expect(assertRef(store, 'users', 'usr_0001').id).toBe('usr_0001');
  });

  it('emitExternal writes a simulated effect to the outbox', () => {
    const before = store.outbox.count();
    const item = emitExternal(ctx, 'email', { to: 'x@example.com', subject: 'Hi' });
    expect(store.outbox.count()).toBe(before + 1);
    expect(item.channel).toBe('email');
  });
});

describe('defineModule', () => {
  const mk = (n: number) => getAction({ ...meta(`M06.A${String(n).padStart(2, '0')}` as `M${number}.A${number}`, `Get thing ${n}`), entity: 'tasks' });

  it('accepts exactly 10 actions with ids matching the module', () => {
    const mod = defineModule({ id: 'M06', key: 'tasks', name: 'Tasks', description: 'd', entity: 'tasks', actions: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(mk) });
    expect(mod.actions).toHaveLength(10);
  });

  it('rejects the wrong number of actions', () => {
    expect(() => defineModule({ id: 'M06', key: 'tasks', name: 'Tasks', description: 'd', entity: 'tasks', actions: [1, 2].map(mk) })).toThrow();
  });

  it('rejects actions from another module or duplicate ids', () => {
    const acts = [1, 2, 3, 4, 5, 6, 7, 8, 9, 9].map(mk);
    expect(() => defineModule({ id: 'M06', key: 'tasks', name: 'Tasks', description: 'd', entity: 'tasks', actions: acts })).toThrow();
    const foreign = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(mk);
    expect(() => defineModule({ id: 'M07', key: 'notes', name: 'Notes', description: 'd', entity: 'notes', actions: foreign })).toThrow();
  });
});

describe('customAction and derived filters (added Day 2)', () => {
  it('customAction keeps metadata and defaults idempotent to risk === read', async () => {
    const countOpen = customAction({
      ...meta('M06.A09', 'Count open tasks'), entity: 'tasks', risk: 'read',
      input: z.object({ ownerId: z.string() }), output: z.object({ count: z.number() }),
      handler: (i, c) => ({ count: c.store.c('tasks').count((t) => t.status === 'open' && t.ownerId === i.ownerId) }),
    });
    expect(countOpen).toMatchObject({ kind: 'custom', risk: 'read', idempotent: true, moduleId: 'M06' });
    const out = await run(countOpen, { ownerId: 'usr_0004' });
    expect(out.count).toBe(store.c('tasks').count((t) => t.status === 'open' && t.ownerId === 'usr_0004'));
    const w = customAction({ ...meta('M06.A10', 'Do thing'), entity: 'tasks', risk: 'write', input: z.object({}), output: z.object({}), handler: () => ({}) });
    expect(w.idempotent).toBe(false);
  });

  it('derived filters receive the handler context (can look at other collections)', async () => {
    const searchTasks = searchAction({
      ...meta('M06.A03', 'Search tasks'), entity: 'tasks', textFields: ['title'],
      filters: {
        ownerActive: derived(z.boolean(), (rec, value, c) => {
          const owner = rec.ownerId ? c.store.c('users').get(String(rec.ownerId)) : undefined;
          return (owner?.status === 'active') === value;
        }),
      },
    });
    const out = await run(searchTasks, { ownerActive: false, limit: 200 });
    for (const t of out.items) expect(t.ownerId ? store.c('users').get(t.ownerId)?.status : undefined).not.toBe('active');
  });
});

describe('matchesText (D-37)', () => {
  it('matches every word in any order, ignoring case; a contiguous phrase still matches', async () => {
    const { matchesText } = await import('./filters.ts');
    expect(matchesText('Review contract for Katelyn Mraz', 'contract review')).toBe(true);
    expect(matchesText('Review contract for Katelyn Mraz', 'MRAZ katelyn')).toBe(true);
    expect(matchesText('Review contract for Katelyn Mraz', 'review contract')).toBe(true);
    expect(matchesText('Review contract for Katelyn Mraz', 'contract renewal')).toBe(false);
    expect(matchesText('anything', '   ')).toBe(true);
  });
});
