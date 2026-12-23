/**
 * M50 Reports. Catalog: "Query business metrics and manage saved reports."
 * A saved report = entity + filters (FilterCond[], symbolic dates allowed and resolved at run time with matchAll)
 * + optional date window on dateField (default createdAt) + optional grouping + metric (count, or sum of metricField).
 * Date windows: YYYY-MM-DD bounds are inclusive in the business time zone; symbolic bounds ("@lastWeek.start") are resolved
 * when the range is set (stored ranges are plain dates) or, for run-time overrides, when the report runs.
 */
import { z } from 'zod';
import { ActionError, getPath, isSymbolicDate, matchAll, resolveSymbolicDate } from '@askai/core';
import type { Clock, FilterCond } from '@askai/core';
import {
  defineModule, getAction, searchAction, createAction, patchAction, customAction,
  eq, contains, assertRef, emitExternal,
} from '../factories/index.ts';
import { ENTITIES } from '@askai/store';
import type { EntityTypes, Store } from '@askai/store';
import { csvCell, resolveBound } from './_shared-e.ts';

type Report = EntityTypes['savedReports'];

const filterCond = z.object({
  field: z.string().min(1).describe('record field or dot path, e.g. "status" or "relatedEntity.id"'),
  op: z.enum(['eq', 'neq', 'in', 'nin', 'gt', 'gte', 'lt', 'lte', 'contains', 'exists']),
  value: z.unknown().optional().describe('literal, array for in/nin, or symbolic date like "@today-30d"'),
});
const filters = z.array(filterCond).max(30);
const dateBound = z.string().describe('YYYY-MM-DD, ISO date-time, or symbolic date such as "@lastWeek.start"');
const metric = z.enum(['count', 'sum']);

interface Group { key: string; count: number; sum: number }
interface Result { count: number; sum: number | null; groups: Group[]; from: string | null; to: string | null }

function assertEntity(store: Store, entity: string): void {
  if (!store.has(entity)) throw new ActionError('VALIDATION', `Unknown entity "${entity}"`);
}

function checkFilters(conds: FilterCond[]): void {
  for (const c of conds) {
    if (typeof c.value === 'string' && c.value.startsWith('@') && !isSymbolicDate(c.value)) {
      throw new ActionError('VALIDATION', `Unknown symbolic date "${c.value}" in filter on ${c.field}`);
    }
    if ((c.op === 'in' || c.op === 'nin') && !Array.isArray(c.value)) throw new ActionError('VALIDATION', `Filter ${c.field} ${c.op} needs an array value`);
  }
}

/** YYYY-MM-DD in the business zone for a bound (symbolic, date or instant). */
function toDateString(value: string, clock: Clock): string {
  if (isSymbolicDate(value)) return resolveSymbolicDate(value, clock).slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const t = Date.parse(value);
  if (Number.isNaN(t)) throw new ActionError('VALIDATION', `Invalid date "${value}"`);
  return new Intl.DateTimeFormat('en-CA', { timeZone: clock.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));
}

interface Window { fromMs: number | null; toMs: number | null }

function evaluate(store: Store, clock: Clock, def: Pick<Report, 'entity' | 'metric' | 'metricField' | 'filters' | 'dateField' | 'groupBy'>, win: Window, extraFilters: FilterCond[] = []): Result {
  assertEntity(store, def.entity);
  const conds = [...def.filters, ...extraFilters];
  const dateField = def.dateField ?? 'createdAt';
  const groups = new Map<string, Group>();
  let count = 0;
  let sum = 0;
  for (const rec of store.c(def.entity as 'contacts').all()) {
    if (!matchAll(rec, conds, clock)) continue;
    if (win.fromMs !== null || win.toMs !== null) {
      const raw = getPath(rec, dateField);
      const t = typeof raw === 'string' ? Date.parse(raw) : NaN;
      if (Number.isNaN(t)) continue;
      if (win.fromMs !== null && t < win.fromMs) continue;
      if (win.toMs !== null && t > win.toMs) continue;
    }
    let v = 0;
    if (def.metric === 'sum') {
      const n = Number(getPath(rec, def.metricField ?? ''));
      v = Number.isFinite(n) ? n : 0;
    }
    count += 1;
    sum += v;
    if (def.groupBy) {
      const raw = getPath(rec, def.groupBy);
      const keys = Array.isArray(raw) ? (raw.length === 0 ? ['(none)'] : raw.map(String)) : [raw === null || raw === undefined || raw === '' ? '(none)' : String(raw)];
      for (const key of keys) {
        const g = groups.get(key) ?? { key, count: 0, sum: 0 };
        g.count += 1;
        g.sum += v;
        groups.set(key, g);
      }
    }
  }
  return {
    count, sum: def.metric === 'sum' ? sum : null,
    groups: [...groups.values()].sort((a, b) => b.count - a.count || a.key.localeCompare(b.key)),
    from: win.fromMs === null ? null : new Date(win.fromMs).toISOString(),
    to: win.toMs === null ? null : new Date(win.toMs).toISOString(),
  };
}

/** Window from overrides, else the saved dateRange. */
function windowFor(report: Report, clock: Clock, from?: string, to?: string): Window {
  const f = from ?? report.dateRange?.from;
  const t = to ?? report.dateRange?.to;
  const win = { fromMs: f ? resolveBound(f, 'from', clock) : null, toMs: t ? resolveBound(t, 'to', clock) : null };
  if (win.fromMs !== null && win.toMs !== null && win.fromMs > win.toMs) throw new ActionError('VALIDATION', 'Date range start is after its end');
  return win;
}

const groupShape = z.object({ key: z.string(), count: z.number(), sum: z.number() });
const resultShape = z.object({ count: z.number(), sum: z.number().nullable(), groups: z.array(groupShape), from: z.string().nullable(), to: z.string().nullable() });
const runInput = z.object({
  id: z.string().describe('savedReports id'),
  from: dateBound.optional().describe('override the saved range start'),
  to: dateBound.optional().describe('override the saved range end'),
  extraFilters: filters.optional().describe('additional filters applied on top of the saved ones'),
  groupBy: z.string().optional().describe('override the saved grouping'),
});

function runDef(report: Report, groupBy?: string): Report {
  return groupBy ? { ...report, groupBy } : report;
}

function rows(report: Report, r: Result): string[][] {
  const head = [report.groupBy ?? 'total', 'count', ...(report.metric === 'sum' ? [`sum_${report.metricField}`] : [])];
  const body = r.groups.length > 0 || report.groupBy
    ? r.groups.map((g) => [g.key, String(g.count), ...(report.metric === 'sum' ? [String(g.sum)] : [])])
    : [['all', String(r.count), ...(report.metric === 'sum' ? [String(r.sum ?? 0)] : [])]];
  return [head, ...body];
}

export default defineModule({
  id: 'M50',
  key: 'reports',
  name: 'Reports',
  description: 'Query business metrics and manage saved reports.',
  entity: 'savedReports',
  actions: [
    createAction({
      id: 'M50.A01', name: 'Create saved report',
      description: 'Save a report definition: which records (entity + filters), which metric (count, or sum of a numeric field), an optional date window (stored as dates; symbolic dates like "@lastMonth.start" are resolved when saved) and an optional grouping field. Symbolic dates inside filters stay symbolic and resolve each time the report runs.',
      synonyms: ['save a report', 'build a new report', 'define a metric report', 'new dashboard report'],
      overlapGroup: 'create',
      useWhen: 'Defining a reusable report. To just get numbers once, create it then Run report.',
      entity: 'savedReports',
      input: z.object({
        name: z.string().min(1).max(160),
        entity: z.string().min(1).describe('collection to report on, e.g. "leads", "invoices", "tickets"'),
        metric: metric.default('count'),
        metricField: z.string().optional().describe('numeric field to sum; required when metric is "sum"'),
        filters: filters.optional(),
        dateField: z.string().optional().describe('date field the window applies to; default createdAt'),
        dateFrom: dateBound.optional(), dateTo: dateBound.optional(),
        groupBy: z.string().optional(),
      }),
      validate: (i, ctx) => {
        assertEntity(ctx.store, i.entity);
        if (i.metric === 'sum' && !i.metricField) throw new ActionError('VALIDATION', 'metricField is required when metric is "sum"');
        if ((i.dateFrom === undefined) !== (i.dateTo === undefined)) throw new ActionError('VALIDATION', 'Provide both dateFrom and dateTo, or neither');
        if (i.dateFrom && i.dateTo && toDateString(i.dateFrom, ctx.clock) > toDateString(i.dateTo, ctx.clock)) throw new ActionError('VALIDATION', 'dateFrom is after dateTo');
        checkFilters(i.filters ?? []);
        if (ctx.store.c('savedReports').count((r) => r.name.toLowerCase() === i.name.trim().toLowerCase()) > 0) {
          throw new ActionError('CONFLICT', `A report named "${i.name}" already exists`);
        }
      },
      build: (i, ctx) => ({
        name: i.name.trim(), entity: i.entity, metric: i.metric, metricField: i.metric === 'sum' ? i.metricField ?? null : null,
        filters: i.filters ?? [], dateField: i.dateField ?? null,
        dateRange: i.dateFrom && i.dateTo ? { from: toDateString(i.dateFrom, ctx.clock), to: toDateString(i.dateTo, ctx.clock) } : null,
        groupBy: i.groupBy ?? null, schedule: null, lastRunAt: null,
      }),
    }),

    getAction({
      id: 'M50.A02', name: 'Get report definition',
      description: 'Fetch a saved report definition by id: entity, filters, date range, grouping and schedule.',
      synonyms: ['report definition', 'report settings', 'what does this report measure'],
      overlapGroup: 'get',
      useWhen: "Only for a report's settings or definition. To see a report's numbers, use Run report.",
      entity: 'savedReports',
    }),

    searchAction({
      id: 'M50.A03', name: 'List saved reports',
      description: 'List saved reports, optionally by name text, entity, or whether they have a delivery schedule.',
      synonyms: ['show my reports', 'which reports exist', 'scheduled reports', 'find report'],
      overlapGroup: 'search',
      useWhen: 'Browsing saved report definitions.',
      entity: 'savedReports',
      textFields: ['name'],
      filters: {
        name: contains('name', z.string()),
        entity: eq('entity', z.string()),
        scheduled: {
          schema: z.boolean(),
          match: (r, v) => ((r as Report).schedule !== null) === v,
        },
      },
      defaultSort: (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
    }),

    patchAction({
      id: 'M50.A04', name: 'Update report filters',
      description: 'Replace the filter conditions of a saved report (FilterCond: field, op, value; symbolic dates allowed and resolved at run time). Pass an empty list to clear filters.',
      synonyms: ['change report criteria', 'narrow the report', 'edit report conditions'],
      entity: 'savedReports',
      input: z.object({ id: z.string(), filters }),
      guard: (_r, i) => checkFilters(i.filters),
      apply: (_r, i) => ({ filters: i.filters }),
    }),

    patchAction({
      id: 'M50.A05', name: 'Set report date range',
      description: 'Set the date window of a saved report (and optionally the date field it applies to). Bounds may be symbolic (e.g. "@thisMonth.start") but are stored as plain dates at the time of setting. Pass both from and to as null to clear the window.',
      synonyms: ['change report period', 'report for last month', 'set reporting window', 'limit report dates'],
      entity: 'savedReports',
      input: z.object({ id: z.string(), from: dateBound.nullable(), to: dateBound.nullable(), dateField: z.string().optional() }),
      guard: (_r, i, ctx) => {
        if ((i.from === null) !== (i.to === null)) throw new ActionError('VALIDATION', 'Provide both from and to, or null for both');
        if (i.from && i.to && toDateString(i.from, ctx.clock) > toDateString(i.to, ctx.clock)) throw new ActionError('VALIDATION', 'from is after to');
      },
      apply: (_r, i, ctx) => ({
        dateRange: i.from && i.to ? { from: toDateString(i.from, ctx.clock), to: toDateString(i.to, ctx.clock) } : null,
        ...(i.dateField ? { dateField: i.dateField } : {}),
      }),
    }),

    patchAction({
      id: 'M50.A06', name: 'Set report grouping',
      description: 'Set the field a saved report groups its results by (e.g. "source", "status", "ownerId"), or null for no grouping.',
      synonyms: ['group report by', 'break down report by', 'change report breakdown'],
      entity: 'savedReports',
      input: z.object({ id: z.string(), groupBy: z.string().min(1).nullable() }),
      apply: (_r, i) => ({ groupBy: i.groupBy }),
    }),

    customAction({
      id: 'M50.A07', name: 'Run report',
      description: 'Evaluate a saved report now against current data: total count (and sum for sum-metrics) plus per-group counts/sums. Filters use matchAll with symbolic dates resolved at run time. Optional overrides for date window, extra filters and grouping do not change the saved report.',
      synonyms: ['get report numbers', 'execute report', 'show report results', 'generate report', 'show me the report', 'show report', 'see the report numbers'],
      needs: ['M50.A03'],
      entity: 'savedReports', risk: 'read',
      input: runInput,
      output: resultShape,
      handler: (i, ctx) => {
        const r = assertRef(ctx.store, 'savedReports', i.id);
        checkFilters(i.extraFilters ?? []);
        return evaluate(ctx.store, ctx.clock, runDef(r, i.groupBy), windowFor(r, ctx.clock, i.from, i.to), i.extraFilters);
      },
    }),

    customAction({
      id: 'M50.A08', name: 'Compare report periods',
      description: 'Run a saved report for a current and a previous period and return both with deltas (absolute and percent) for count and sum. Defaults: current = saved date range; previous = the equally long period immediately before it.',
      synonyms: ['compare to last period', 'month over month', 'this week vs last week', 'trend vs previous'],
      needs: ['M50.A03'],
      entity: 'savedReports', risk: 'read',
      input: z.object({
        id: z.string(), currentFrom: dateBound.optional(), currentTo: dateBound.optional(),
        previousFrom: dateBound.optional(), previousTo: dateBound.optional(),
      }),
      output: z.object({
        current: resultShape, previous: resultShape,
        delta: z.object({ count: z.number(), countPct: z.number().nullable(), sum: z.number().nullable(), sumPct: z.number().nullable() }),
      }),
      handler: (i, ctx) => {
        const r = assertRef(ctx.store, 'savedReports', i.id);
        const cur = windowFor(r, ctx.clock, i.currentFrom, i.currentTo);
        if (cur.fromMs === null || cur.toMs === null) throw new ActionError('VALIDATION', 'Comparison needs a current period: set the report date range or pass currentFrom and currentTo');
        let prev: Window;
        if (i.previousFrom || i.previousTo) {
          if (!i.previousFrom || !i.previousTo) throw new ActionError('VALIDATION', 'Provide both previousFrom and previousTo, or neither');
          prev = windowFor(r, ctx.clock, i.previousFrom, i.previousTo);
        } else {
          const len = cur.toMs - cur.fromMs + 1;
          prev = { fromMs: cur.fromMs - len, toMs: cur.fromMs - 1 };
        }
        const current = evaluate(ctx.store, ctx.clock, r, cur);
        const previous = evaluate(ctx.store, ctx.clock, r, prev);
        const pct = (a: number, b: number): number | null => (b === 0 ? null : Math.round(((a - b) / b) * 1000) / 10);
        return {
          current, previous,
          delta: {
            count: current.count - previous.count, countPct: pct(current.count, previous.count),
            sum: current.sum === null || previous.sum === null ? null : current.sum - previous.sum,
            sumPct: current.sum === null || previous.sum === null ? null : pct(current.sum, previous.sum),
          },
        };
      },
    }),

    customAction({
      id: 'M50.A09', name: 'Export report results',
      description: 'Run a saved report and return its results as CSV text (header + one row per group, or a single total row). Nothing is sent anywhere; use Schedule report delivery for recurring email.',
      synonyms: ['download report as csv', 'export report', 'report to spreadsheet', 'csv of report'],
      needs: ['M50.A03'],
      entity: 'savedReports', risk: 'read',
      input: runInput,
      output: z.object({ filename: z.string(), mimeType: z.literal('text/csv'), rowCount: z.number(), csv: z.string() }),
      handler: (i, ctx) => {
        const r = assertRef(ctx.store, 'savedReports', i.id);
        checkFilters(i.extraFilters ?? []);
        const def = runDef(r, i.groupBy);
        const res = evaluate(ctx.store, ctx.clock, def, windowFor(r, ctx.clock, i.from, i.to), i.extraFilters);
        const table = rows(def, res);
        return {
          filename: `${r.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}.csv`,
          mimeType: 'text/csv' as const, rowCount: table.length - 1,
          csv: table.map((row) => row.map(csvCell).join(',')).join('\n') + '\n',
        };
      },
    }),

    customAction({
      id: 'M50.A10', name: 'Schedule report delivery',
      description: 'Schedule a saved report to be emailed to recipients daily, weekly or monthly (simulated outbox). External: people outside the app receive data. Replaces any existing schedule.',
      synonyms: ['email report regularly', 'send me this report every week', 'recurring report delivery', 'automate report email'],
      overlapGroup: 'schedule',
      useWhen: 'Recurring delivery of a saved report. For scheduling an email/SMS to a contact use M13/M12.',
      needs: ['M50.A03'],
      kind: 'patch', entity: 'savedReports', risk: 'external', idempotent: false,
      input: z.object({ id: z.string(), frequency: z.enum(['daily', 'weekly', 'monthly']), recipients: z.array(z.email()).min(1).max(20) }),
      output: ENTITIES.savedReports.schema,
      handler: (i, ctx) => {
        const r = assertRef(ctx.store, 'savedReports', i.id);
        const recipients = [...new Set(i.recipients.map((e) => e.toLowerCase()))];
        emitExternal(ctx, 'email', { kind: 'report_schedule', reportId: r.id, reportName: r.name, frequency: i.frequency, recipients });
        return ctx.store.c('savedReports').update(r.id, { schedule: { frequency: i.frequency, recipients } }).after!;
      },
    }),
  ],
});
