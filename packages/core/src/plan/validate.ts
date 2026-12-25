/** Static plan validation + dependency waves (DESIGN §4, §4.2). Messages are fed back to the planner for repair. */
import { z } from 'zod';
import type { ActionStep, Plan, Registry } from '../types.ts';
import { LOOKS_SYMBOLIC, isSymbolicDate } from '../dates.ts';
import { REF_RE } from './refs.ts';
import { badIds, wrongIdMessage } from './ids.ts';
import { UNKNOWN, headField, outputShape, unknownNested, type Fields, type Shape } from './shapes.ts';

export interface PlanError { stepId: string; code: string; message: string }
export interface PlanValidation {
  ok: boolean;
  errors: PlanError[];
  waves: string[][];
  /** Direct dependencies of each step (refs + dependsOn); the executor uses them to skip dependents of failures. */
  deps: Record<string, string[]>;
}

const OPS = new Set(['filter', 'exclude', 'intersect', 'pick', 'dedupe', 'sort', 'limit', 'group_count', 'assign_round_robin', 'if', 'replan']);
const STEP_REF = /(?:\$|\{\{\s*)(s\d+)\b/g;
const ITEM_REF = /\$item\b|\{\{\s*item\b/;
/** A whole string written like a ref ("$booking_page_id") that isn't one. "$500" and prose are left alone. */
const isBadRef = (s: string): boolean => /^\$[A-Za-z_{]\S*$/.test(s) && !REF_RE.test(s);
const TEMPLATE = /\{\{\s*((?:s\d+|item)[^}]*?)\s*\}\}/g;
/** Upper bound on plan size: far above any real request, low enough to stop a degenerate plan (D-28). */
export const MAX_PLAN_STEPS = 25;

function strings(v: unknown): string[] {
  if (typeof v === 'string') return [v];
  if (Array.isArray(v)) return v.flatMap(strings);
  if (typeof v === 'object' && v !== null) return Object.values(v).flatMap(strings);
  return [];
}

/** What a step yields, for checking later refs. Row-preserving operators pass their input's shape through. */
function shapeOf(step: Plan['steps'][number], registry: Registry, rowFields: (ref: unknown) => Fields): Shape {
  if ('action' in step) {
    const def = registry.action(step.action);
    if (!def) return UNKNOWN;
    const out = outputShape(def.output);
    // forEach collects one output per item
    return step.forEach === undefined ? out : { list: true, fields: out.list ? null : out.fields, top: null };
  }
  const list = (fields: Fields): Shape => ({ list: true, fields, top: null });
  switch (step.op) {
    case 'filter': case 'exclude': case 'intersect': case 'dedupe': case 'sort': case 'limit':
      return list(rowFields(step.from));
    case 'pick': return list(new Set(step.fields.map(headField)));
    case 'group_count': return list(new Set(['key', 'count']));
    case 'assign_round_robin': {
      const f = rowFields(step.items);
      return list(f ? new Set([...f, step.as]) : null);
    }
    default: return UNKNOWN;
  }
}

/** Field names an operator reads from its input rows. */
function checkOpFields(step: Extract<Plan['steps'][number], { op: string }>, rowFields: (ref: unknown) => Fields,
  unknownField: (id: string, field: string, source: string, fields: Fields) => void): void {
  const from = 'from' in step ? step.from : undefined;
  const check = (field: string): void => unknownField(step.id, field, `${String(from)} rows`, rowFields(from));
  switch (step.op) {
    case 'filter': step.where.forEach((c) => check(c.field)); break;
    case 'pick': step.fields.forEach(check); break;
    case 'exclude': case 'intersect': case 'dedupe': case 'sort': case 'group_count': check(step.by); break;
    default:
  }
}

/** Checks a plan before anything runs: known actions, arguments against their schemas, and refs only to earlier steps. */
export function validatePlan(plan: Plan, registry: Registry): PlanValidation {
  const errors: PlanError[] = [];
  const err = (stepId: string, code: string, message: string): void => { errors.push({ stepId, code, message }); };
  if (plan.steps.length === 0) {
    err('', 'EMPTY_PLAN', 'The plan has no steps. Add at least one action or operator step.');
    return { ok: false, errors, waves: [], deps: {} };
  }
  if (plan.steps.length > MAX_PLAN_STEPS) {
    err('', 'TOO_MANY_STEPS', `The plan has ${plan.steps.length} steps; the limit is ${MAX_PLAN_STEPS}. Use forEach over a list instead of one step per record.`);
  }

  const allIds = new Set(plan.steps.map((s) => s.id));
  const defined = new Set<string>();
  const deps = new Map<string, Set<string>>();
  const shapes = new Map<string, Shape>();

  /** Fields of the rows a list ref yields ("$s1", "$s1.items", "$s1[*]"); null when unknown. */
  const rowFields = (ref: unknown): Fields => {
    const m = typeof ref === 'string' ? /^\$(s\d+)(|\.items|\.items\[\*\]|\[\*\])$/.exec(ref) : null;
    const sh = m ? shapes.get(m[1]!) : undefined;
    return sh && (sh.list || m![2] === '') ? sh.fields : null;
  };
  const unknownField = (id: string, path: string, source: string, fields: Fields): void => {
    const head = headField(path);
    if (!fields || head === '') return;
    const bad = fields.has(head) ? unknownNested(fields, path) : { field: head, parent: '', valid: [...fields] };
    if (!bad) return;
    const of = bad.parent ? `"${bad.parent}" in ${source}` : source;
    err(id, 'UNKNOWN_FIELD', `Step ${id} uses field "${bad.field}" of ${of}, which has no such field. Available: ${bad.valid.slice(0, 25).join(', ')}.`);
  };
  /** Field part of a ref, checked against the referenced step's declared output. */
  const checkRefFields = (id: string, ref: string, itemFields: Fields): void => {
    const m = /^\$(s\d+|item)(.*)$/.exec(ref);
    if (!m) return;
    const path = m[2]!.replace(/^\./, '');
    if (m[1] === 'item') { unknownField(id, path, '$item', itemFields); return; }
    const sh = shapes.get(m[1]!);
    if (!sh || path === '' || path === 'count' || path === 'ids') return;
    if (!sh.list) { unknownField(id, path, m[1]!, sh.fields); return; }
    const row = /^(?:items)?\[[^\]]*\]\.?(.*)$/.exec(path);
    if (row) unknownField(id, row[1]!, `${m[1]} rows`, sh.fields);
    else if (headField(path) !== 'items') unknownField(id, path, m[1]!, sh.top);
  };

  for (const step of plan.steps) {
    const { id } = step;
    if (defined.has(id)) err(id, 'DUPLICATE_ID', `Step id ${id} is used more than once. Give every step a unique id.`);
    const refs = deps.get(id) ?? new Set<string>();
    deps.set(id, refs);

    const { forEach } = step as { forEach?: string };
    const rest = Object.fromEntries(Object.entries(step).filter(([k]) => !['id', 'label', 'forEach'].includes(k)));
    const texts = strings(rest);

    if ('action' in step) {
      const def = registry.action(step.action);
      if (!def) err(id, 'UNKNOWN_ACTION', `Action ${step.action} does not exist. Use only action ids from the provided catalog.`);
      else {
        const schema = z.toJSONSchema(def.input, { io: 'input', unrepresentable: 'any' }) as { properties?: Record<string, unknown>; required?: string[] };
        const props = schema.properties;
        // every required argument must be given, as a literal or a reference (D-47); optional ones and defaults may be left out
        const given = (step as ActionStep).args ?? {};
        const missing = (schema.required ?? []).filter((k) => !(k in given));
        if (missing.length) err(id, 'MISSING_ARG', `Action ${step.action} needs ${missing.map((k) => `"${k}"`).join(', ')}, which the step doesn't give. Look the value up in an earlier step, or ask the user if it can't be found.`);
        if (props) {
          for (const key of Object.keys((step as ActionStep).args)) {
            if (!(key in props)) err(id, 'UNKNOWN_ARG', `Action ${step.action} has no argument "${key}". Valid arguments: ${Object.keys(props).join(', ')}.`);
          }
        }
      }
      if (forEach !== undefined && (typeof forEach !== 'string' || !REF_RE.test(forEach) || forEach.startsWith('$item'))) {
        err(id, 'BAD_FOREACH', `forEach must be a reference to a list, like "$s1" or "$s1.items[*].id"; got ${JSON.stringify(forEach)}.`);
      }
    } else if (!OPS.has((step as { op?: string }).op ?? '')) {
      err(id, 'UNKNOWN_OP', `Unknown operator "${(step as { op?: string }).op}". Use one of: ${[...OPS].join(', ')}.`);
    }

    if (forEach === undefined && texts.some((t) => ITEM_REF.test(t))) {
      err(id, 'ITEM_OUTSIDE_FOREACH', `Step ${id} uses $item or {{item...}} but has no forEach. Add forEach with a list reference.`);
    }
    if (typeof forEach === 'string' && REF_RE.test(forEach)) checkRefFields(id, forEach, null);
    const itemFields = forEach === undefined ? null : rowFields(forEach);
    for (const t of texts) {
      if (isBadRef(t)) err(id, 'BAD_REF', `Step ${id}: "${t}" is not a valid reference. Use $<stepId>..., $item... or $last.<stepId>.created/updated; if the value comes from a record, add a step that looks it up.`);
      if (REF_RE.test(t)) checkRefFields(id, t, itemFields);
      for (const tm of t.matchAll(TEMPLATE)) checkRefFields(id, `$${tm[1]!.trim()}`, itemFields);
      if ((/^@\S*$/.test(t) || LOOKS_SYMBOLIC.test(t)) && !isSymbolicDate(t)) {
        err(id, 'BAD_DATE', `"${t}" is not a supported date. Use @now, @today, @tomorrow, @yesterday, @lastWeek.start/end, @thisWeek.start/end, @nextWeek.start/end, @lastMonth.start/end, @thisMonth.start/end, or @today-15d / @today+7d, optionally followed by a 24-hour local time ("@tomorrow 15:00").`);
      }
    }
    // a literal in an id argument must be one of the expected entity's ids (D-43); refs are checked in the preview
    if ('action' in step) {
      const def = registry.action(step.action);
      const given = (step as ActionStep).args ?? {};
      for (const bad of def ? badIds(given, registry, def.entity, (v) => REF_RE.test(v) || isBadRef(v)) : []) {
        err(id, 'WRONG_ID', wrongIdMessage(id, def!.id, bad.value, bad.entity, bad.prefix));
      }
    }
    for (const t of [...texts, ...(typeof forEach === 'string' ? [forEach] : [])]) {
      for (const m of t.matchAll(STEP_REF)) {
        const ref = m[1]!;
        if (!defined.has(ref) || ref === id) err(id, 'FORWARD_REF', `Step ${id} refers to ${ref}, which is not defined earlier in the plan. A step may only use results of steps listed before it.`);
        if (ref !== id) refs.add(ref);
      }
    }
    // a replan's `after` lists plain step ids: it must wait for them like dependsOn (they are not $refs)
    const after = 'op' in step && step.op === 'replan' ? step.after ?? [] : [];
    for (const d of [...((step as ActionStep).dependsOn ?? []), ...after]) {
      if (!allIds.has(d)) err(id, 'FORWARD_REF', `Step ${id} dependsOn ${d}, which does not exist.`);
      else if (d !== id) refs.add(d);
    }
    shapes.set(id, shapeOf(step, registry, rowFields));
    if (!('action' in step)) checkOpFields(step, rowFields, unknownField);
    defined.add(id);
  }

  // topological levels; dependencies on unknown ids are already reported above
  const waves: string[][] = [];
  const done = new Set<string>();
  let remaining = [...deps.keys()];
  while (remaining.length > 0) {
    const wave = remaining.filter((id) => [...deps.get(id)!].every((d) => done.has(d) || !deps.has(d)));
    if (wave.length === 0) {
      err(remaining[0]!, 'CYCLE', `Steps ${remaining.join(', ')} depend on each other in a cycle. Remove a dependsOn or reference so they can run in order.`);
      break;
    }
    waves.push(wave);
    wave.forEach((id) => done.add(id));
    remaining = remaining.filter((id) => !done.has(id));
  }
  return { ok: errors.length === 0, errors, waves, deps: Object.fromEntries([...deps].map(([k, v]) => [k, [...v]])) };
}
