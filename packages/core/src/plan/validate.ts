/** Static plan validation + dependency waves (DESIGN §4, §4.2). Messages are fed back to the planner for repair. */
import { z } from 'zod';
import type { ActionStep, Plan, Registry } from '../types.ts';
import { isSymbolicDate } from '../dates.ts';
import { REF_RE } from './refs.ts';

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

function strings(v: unknown): string[] {
  if (typeof v === 'string') return [v];
  if (Array.isArray(v)) return v.flatMap(strings);
  if (typeof v === 'object' && v !== null) return Object.values(v).flatMap(strings);
  return [];
}

export function validatePlan(plan: Plan, registry: Registry): PlanValidation {
  const errors: PlanError[] = [];
  const err = (stepId: string, code: string, message: string): void => { errors.push({ stepId, code, message }); };
  if (plan.steps.length === 0) {
    err('', 'EMPTY_PLAN', 'The plan has no steps. Add at least one action or operator step.');
    return { ok: false, errors, waves: [], deps: {} };
  }

  const allIds = new Set(plan.steps.map((s) => s.id));
  const defined = new Set<string>();
  const deps = new Map<string, Set<string>>();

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
        const props = z.toJSONSchema(def.input, { io: 'input', unrepresentable: 'any' }).properties;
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
    for (const t of texts) {
      if (/^@\S*$/.test(t) && !isSymbolicDate(t)) {
        err(id, 'BAD_DATE', `"${t}" is not a supported date. Use @now, @today, @tomorrow, @yesterday, @lastWeek.start/end, @thisWeek.start/end, @nextWeek.start/end, @lastMonth.start/end, @thisMonth.start/end, or @today-15d / @today+7d.`);
      }
    }
    for (const t of [...texts, ...(typeof forEach === 'string' ? [forEach] : [])]) {
      for (const m of t.matchAll(STEP_REF)) {
        const ref = m[1]!;
        if (!defined.has(ref) || ref === id) err(id, 'FORWARD_REF', `Step ${id} refers to ${ref}, which is not defined earlier in the plan. A step may only use results of steps listed before it.`);
        if (ref !== id) refs.add(ref);
      }
    }
    for (const d of (step as ActionStep).dependsOn ?? []) {
      if (!allIds.has(d)) err(id, 'FORWARD_REF', `Step ${id} dependsOn ${d}, which does not exist.`);
      else if (d !== id) refs.add(d);
    }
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
