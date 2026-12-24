/**
 * Answers for read plans that code can state exactly (config `readTemplates`), in place of the summary model call.
 * The choice rests on the plan's shape and the result data only, never on the wording of the request. Anything a
 * template cannot state returns undefined and is summarised as before.
 */
import type { Plan, PlanStep, Registry, StepResult } from '../types.ts';
import { idPrefix } from '../plan/ids.ts';

/** Most records or groups named in an answer. */
const NAMED = 10;
/** Names kept for the turn summary that later prompts see: no more rows than a result preview holds. */
const NOTED = 3;
/** Operators whose output is still a list of the source's records, unranked. */
const SUBSETS = new Set(['filter', 'exclude', 'intersect', 'dedupe']);

/** `message` is shown to the user; `note` goes into the turn summary. */
export interface Templated { message: string; note: string }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const rowsOf = (data: unknown): unknown[] | undefined =>
  Array.isArray(data) ? data : isObj(data) && Array.isArray(data.items) ? data.items : undefined;

/** "emailMessages" → "email messages", or "email message" for one. */
function label(entity: string, n: number): string {
  const many = entity.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  if (n !== 1) return many;
  if (many.endsWith('ies')) return `${many.slice(0, -3)}y`;
  return /(ss|x|ch|sh)es$/.test(many) ? many.slice(0, -2) : many.replace(/s$/, '');
}

function displayName(row: unknown): string | undefined {
  if (!isObj(row)) return undefined;
  const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  const person = [text(row.firstName), text(row.lastName)].filter(Boolean).join(' ');
  return text(row.name) ?? text(row.title) ?? text(row.number) ?? text(row.subject) ?? (person || undefined);
}

/** Ids of the steps a step reads or waits for. */
function inputs(step: PlanStep): string[] {
  return [...JSON.stringify({ ...step, label: '' }).matchAll(/\$(s\d+)|"(?:dependsOn|after)":\[([^\]]*)\]/g)]
    .flatMap((m) => m[1] ?? m[2]!.match(/s\d+/g) ?? []);
}

/** The last step, provided every other step only feeds it: one result, not several to relate or compare. */
function onlyResult(plan: Plan): PlanStep | undefined {
  const last = plan.steps.at(-1);
  if (!last) return undefined;
  const feeding = new Set([last.id]);
  for (const step of [...plan.steps].reverse()) if (feeding.has(step.id)) for (const id of inputs(step)) feeding.add(id);
  return plan.steps.every((st) => feeding.has(st.id)) ? last : undefined;
}

/** The entity whose records a step's rows are: its action's, followed back through operators that keep records. */
function sourceOf(plan: Plan, step: PlanStep, registry: Registry): { entity: string; action: boolean } | undefined {
  if ('action' in step) {
    const def = registry.action(step.action);
    // only list actions: other reads compute figures that a list of names would drop
    return def?.risk === 'read' && def.kind === 'search' && step.forEach === undefined ? { entity: def.entity, action: true } : undefined;
  }
  if (!SUBSETS.has(step.op)) return undefined;
  const from = 'from' in step ? /^\$(s\d+)(\.items)?$/.exec(step.from)?.[1] : undefined;
  const prev = plan.steps.find((st) => st.id === from);
  const source = prev && sourceOf(plan, prev, registry);
  return source && { entity: source.entity, action: false };
}

export function readTemplate(plan: Plan, results: Record<string, StepResult>, registry: Registry): Templated | undefined {
  const complete = plan.steps.every((st) => {
    const r = results[st.id];
    return r?.status === 'done' && !r.items && !('action' in st && registry.action(st.action)?.risk !== 'read');
  });
  const step = complete ? onlyResult(plan) : undefined;
  const h = step && results[step.id]?.handle;
  // a step that looks up one named record is asked for that record's details, which a count and a name don't give
  if (!step || h?.kind !== 'list' || ('action' in step && step.expect === 'one')) return undefined;
  const rows = rowsOf(h.data);
  if (!rows) return undefined;
  const cut = plan.steps.some((st) => st.id !== step.id && results[st.id]?.handle?.truncated);

  if ('op' in step && step.op === 'group_count') return groups(plan, step, rows, cut || isPartial(plan, results, step), registry);

  const source = sourceOf(plan, step, registry);
  if (!source) return undefined;
  // rows of another kind than the action's entity can't be named by it (a preview of a saved list, a join table)
  const data = h.data;
  if (isObj(data) && typeof data.entity === 'string' && data.entity !== source.entity) return undefined;
  const prefix = idPrefix(registry, source.entity);
  if (prefix && h.ids.some((id) => !id.startsWith(prefix))) return undefined;

  const total = h.total ?? h.count;
  // an operator over an incomplete list may have missed records, so its count is a floor
  const floor = !source.action && (cut || isPartial(plan, results, step));
  if (total === 0) {
    const message = `No ${label(source.entity, 0)} matched.${floor || h.truncated ? ' Not every record was checked, so this may be incomplete.' : ''}`;
    return { message, note: message };
  }
  const names = rows.slice(0, NAMED).map(displayName);
  if (names.some((n) => n === undefined)) return undefined;
  const head = `${floor ? 'At least ' : ''}${total} ${label(source.entity, total)}`;
  const gap = floor ? ' Not every record was checked, so this list is incomplete.'
    : total > rows.length ? ` Only ${rows.length} were retrieved, so this list is incomplete.` : h.truncated ? ' This list is incomplete.' : '';
  const shown = (n: number): string => `${total > n ? ` First ${Math.min(n, names.length)}:` : ''} ${names.slice(0, n).join(', ')}`;
  return {
    message: total > names.length || gap ? `${head}.${gap}${shown(NAMED)}.` : `${head}: ${names.join(', ')}.`,
    note: total > NOTED ? `${head}.${gap}${shown(NOTED)}.` : `${head}: ${names.join(', ')}.`,
  };
}

/** A list feeding this step holds fewer rows than matched. */
function isPartial(plan: Plan, results: Record<string, StepResult>, last: PlanStep): boolean {
  return plan.steps.some((st) => {
    const h = results[st.id]?.handle;
    return st.id !== last.id && h?.total !== undefined && h.total > h.count;
  });
}

function groups(plan: Plan, step: Extract<PlanStep, { op: 'group_count' }>, rows: unknown[], partial: boolean, registry: Registry): Templated | undefined {
  const prev = plan.steps.find((st) => st.id === /^\$(s\d+)(\.items)?$/.exec(step.from)?.[1]);
  const source = prev && sourceOf(plan, prev, registry);
  if (!source || rows.length > NAMED) return undefined;
  const parts = rows.map((r) => {
    if (!isObj(r) || typeof r.count !== 'number') return undefined;
    const key = r.key ?? 'none';
    // record ids and nested values are not readable group names
    return typeof key === 'boolean' || typeof key === 'number' || (typeof key === 'string' && !/^[a-z]+_\d+$/.test(key))
      ? `${String(key)} ${r.count}` : undefined;
  });
  if (parts.some((p) => p === undefined)) return undefined;
  const gap = partial ? ' Not every record was counted, so these are incomplete.' : '';
  if (!parts.length) {
    const message = `No ${label(source.entity, 0)} matched.${gap}`;
    return { message, note: message };
  }
  const head = `${label(source.entity, 2).replace(/^./, (c) => c.toUpperCase())} by ${step.by}`;
  const note = parts.length > NOTED ? `${head}: ${parts.slice(0, NOTED).join(', ')}, …${gap}` : `${head}: ${parts.join(', ')}.${gap}`;
  return { message: `${head}: ${parts.join(', ')}.${gap}`, note };
}
