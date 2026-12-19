import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type FixedClock, type Store } from '@askai/store';

let store: Store;
let ctx: HandlerContext<Store>;
beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});
import mod from './m50-reports.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any

const mk = (over: Record<string, unknown> = {}) => run('M50.A01', { name: `R${store.c('savedReports').count()}`, entity: 'leads', ...over });

describe('M50 Reports', () => {
  it('has the 10 catalog actions with exact names and risk tags', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Create saved report', 'Get report definition', 'List saved reports', 'Update report filters', 'Set report date range',
      'Set report grouping', 'Run report', 'Compare report periods', 'Export report results', 'Schedule report delivery',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M50.A07': 'read', 'M50.A08': 'read', 'M50.A09': 'read', 'M50.A10': 'external', 'M50.A01': 'write' });
  });

  it('create validates entity, sum metric, filters and the date window', async () => {
    await expect(mk({ entity: 'nope' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(mk({ metric: 'sum' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(mk({ filters: [{ field: 'createdAt', op: 'gte', value: '@nextDecade' }] })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(mk({ filters: [{ field: 'status', op: 'in', value: 'new' }] })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(mk({ dateFrom: '2026-12-01' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(mk({ dateFrom: '2026-12-10', dateTo: '2026-12-01' })).rejects.toMatchObject({ code: 'VALIDATION' });
    const r = await mk({ name: 'By source', groupBy: 'source', dateFrom: '@thisMonth.start', dateTo: '2026-12-31' });
    expect(r).toMatchObject({ metric: 'count', groupBy: 'source', dateRange: { from: '2026-12-01', to: '2026-12-31' }, schedule: null });
    await expect(mk({ name: 'by SOURCE' })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('list: name contains, scheduled filter', async () => {
    const sched = await run('M50.A03', { scheduled: true });
    expect(sched.total).toBe(store.c('savedReports').count((r) => r.schedule !== null));
    expect((await run('M50.A03', { name: 'TICKETS' })).items[0].name).toBe('Tickets by Priority');
  });

  it('run: grouped counts equal a direct count over the store', async () => {
    const r = await mk({ groupBy: 'source' });
    const res = await run('M50.A07', { id: r.id });
    const leads = store.c('leads').all();
    expect(res.count).toBe(leads.length);
    for (const g of res.groups) expect(g.count).toBe(leads.filter((l) => l.source === g.key).length);
    expect(res.groups.reduce((a: number, g: { count: number }) => a + g.count, 0)).toBe(leads.length);
    expect(res.sum).toBeNull();
  });

  it('run: filters use matchAll and symbolic dates resolve at run time against the clock', async () => {
    const r = await mk({ entity: 'tasks', filters: [{ field: 'status', op: 'eq', value: 'open' }, { field: 'dueAt', op: 'lt', value: '@now' }] });
    const now = store.clock.now().getTime();
    const expected = store.c('tasks').count((t) => t.status === 'open' && t.dueAt !== null && Date.parse(t.dueAt) < now);
    expect((await run('M50.A07', { id: r.id })).count).toBe(expected);
    (store.clock as FixedClock).advance(30 * 86_400_000);
    const later = store.c('tasks').count((t) => t.status === 'open' && t.dueAt !== null && Date.parse(t.dueAt) < store.clock.now().getTime());
    expect((await run('M50.A07', { id: r.id })).count).toBe(later);
    expect(later).toBeGreaterThanOrEqual(expected);
  });

  it('run: sum metric over a numeric field with a date window (inclusive in the business zone)', async () => {
    const r = await mk({ entity: 'invoices', metric: 'sum', metricField: 'total', dateField: 'createdAt', dateFrom: '2000-01-01', dateTo: '2100-01-01' });
    const all = store.c('invoices').all();
    const res = await run('M50.A07', { id: r.id });
    expect(res.count).toBe(all.length);
    expect(res.sum).toBe(all.reduce((s, i) => s + i.total, 0));
    const none = await run('M50.A07', { id: r.id, from: '2000-01-01', to: '2000-01-02' });
    expect(none).toMatchObject({ count: 0, sum: 0, groups: [] });
  });

  it('run: day-granular bounds include the whole end day in IST', async () => {
    const r = await mk({ entity: 'tasks' });
    const t = store.c('tasks').insert({ title: 'late', description: '', contactId: null, relatedEntity: null, ownerId: null, dueAt: null, priority: 'low', status: 'open', completedAt: null, createdAt: '2026-12-16T23:59:00+05:30' });
    const day = await run('M50.A07', { id: r.id, from: '2026-12-16', to: '2026-12-16', extraFilters: [{ field: 'id', op: 'eq', value: t.id }] });
    expect(day.count).toBe(1);
    const next = await run('M50.A07', { id: r.id, from: '2026-12-17', to: '2026-12-17', extraFilters: [{ field: 'id', op: 'eq', value: t.id }] });
    expect(next.count).toBe(0);
  });

  it('update filters / date range / grouping persist; symbolic range is stored as dates', async () => {
    const r = await mk();
    expect((await run('M50.A04', { id: r.id, filters: [{ field: 'status', op: 'eq', value: 'new' }] })).filters).toHaveLength(1);
    await expect(run('M50.A04', { id: r.id, filters: [{ field: 'x', op: 'gt', value: '@bogus' }] })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(await run('M50.A05', { id: r.id, from: '@lastWeek.start', to: '@lastWeek.end', dateField: 'createdAt' })).toMatchObject({ dateRange: { from: '2026-12-07', to: '2026-12-13' }, dateField: 'createdAt' });
    await expect(run('M50.A05', { id: r.id, from: '2026-12-10', to: null })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect((await run('M50.A05', { id: r.id, from: null, to: null })).dateRange).toBeNull();
    expect((await run('M50.A06', { id: r.id, groupBy: 'status' })).groupBy).toBe('status');
    expect((await run('M50.A06', { id: r.id, groupBy: null })).groupBy).toBeNull();
  });

  it('compare: current vs previous with deltas; previous defaults to the preceding equal period', async () => {
    const r = await mk({ entity: 'tasks' });
    const mkTask = (createdAt: string) => store.c('tasks').insert({ title: 't', description: '', contactId: null, relatedEntity: null, ownerId: null, dueAt: null, priority: 'low', status: 'open', completedAt: null, createdAt });
    mkTask('2026-12-10T12:00:00+05:30'); mkTask('2026-12-11T12:00:00+05:30'); mkTask('2026-12-12T12:00:00+05:30'); // week of Dec 7
    mkTask('2026-12-01T12:00:00+05:30'); // week of Nov 30
    const filter = [{ field: 'title', op: 'eq', value: 't' }];
    await run('M50.A04', { id: r.id, filters: filter });
    const cmp = await run('M50.A08', { id: r.id, currentFrom: '@lastWeek.start', currentTo: '@lastWeek.end' });
    expect(cmp.current.count).toBe(3);
    expect(cmp.previous.count).toBe(1);
    expect(cmp.delta).toMatchObject({ count: 2, countPct: 200, sum: null });
    const explicit = await run('M50.A08', { id: r.id, currentFrom: '2026-12-07', currentTo: '2026-12-13', previousFrom: '2026-11-30', previousTo: '2026-12-06' });
    expect(explicit.previous.count).toBe(1);
    await expect(run('M50.A08', { id: r.id })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M50.A08', { id: r.id, currentFrom: '2026-12-07', currentTo: '2026-12-13', previousFrom: '2026-11-30' })).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('compare: percent is null when the previous period is empty; sums are compared', async () => {
    const r = await mk({ entity: 'invoices', metric: 'sum', metricField: 'total' });
    const res = await run('M50.A08', { id: r.id, currentFrom: '2000-01-01', currentTo: '2100-01-01', previousFrom: '1990-01-01', previousTo: '1990-12-31' });
    expect(res.previous.count).toBe(0);
    expect(res.delta.countPct).toBeNull();
    expect(res.delta.sum).toBe(res.current.sum);
    expect(res.delta.sumPct).toBeNull();
  });

  it('export returns CSV with a header, one row per group, and escapes cells', async () => {
    const r = await mk({ groupBy: 'source' });
    const out = await run('M50.A09', { id: r.id });
    const lines = out.csv.trim().split('\n');
    expect(lines[0]).toBe('source,count');
    expect(out).toMatchObject({ mimeType: 'text/csv', rowCount: lines.length - 1 });
    const res = await run('M50.A07', { id: r.id });
    expect(lines.slice(1)).toEqual(res.groups.map((g: { key: string; count: number }) => `${g.key},${g.count}`));
    const total = await mk({ entity: 'invoices', metric: 'sum', metricField: 'total' });
    expect((await run('M50.A09', { id: total.id })).csv.split('\n')[0]).toBe('total,count,sum_total');
    const tricky = await mk({ entity: 'tasks', groupBy: 'title' });
    store.c('tasks').insert({ title: 'a,"b"', description: '', contactId: null, relatedEntity: null, ownerId: null, dueAt: null, priority: 'low', status: 'open', completedAt: null });
    expect((await run('M50.A09', { id: tricky.id })).csv).toContain('"a,""b""",1');
  });

  it('schedule delivery is external, replaces the schedule, validates recipients', async () => {
    const r = await mk();
    const before = store.outbox.count();
    const out = await run('M50.A10', { id: r.id, frequency: 'weekly', recipients: ['Ops@acme.test', 'ops@acme.test', 'cfo@acme.test'] });
    expect(out.schedule).toEqual({ frequency: 'weekly', recipients: ['ops@acme.test', 'cfo@acme.test'] });
    expect(store.outbox.count()).toBe(before + 1);
    expect(store.outbox.all().at(-1)).toMatchObject({ channel: 'email', payload: { kind: 'report_schedule', reportId: r.id } });
    expect(() => act('M50.A10').input.parse({ id: r.id, frequency: 'weekly', recipients: ['not-an-email'] })).toThrow();
    expect(() => act('M50.A10').input.parse({ id: r.id, frequency: 'weekly', recipients: [] })).toThrow();
    await expect(run('M50.A10', { id: 'rpt_9999', frequency: 'daily', recipients: ['a@b.co'] })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('every seeded report runs without error', async () => {
    for (const r of store.c('savedReports').all()) {
      const res = await run('M50.A07', { id: r.id });
      expect(res.count).toBeGreaterThanOrEqual(0);
    }
  });
});
