/** Leaner planner output (config `leanPlan`): the model writes no step labels and code builds them from the step. */
import type { Plan, PlanStep, Registry } from '../types.ts';
import { REF_RE } from '../plan/index.ts';
import { PLANNER_SYSTEM } from './prompts.ts';

const OUTPUT_RULES = `# Output
- The reply is the JSON object alone, on one line without indentation: nothing before or after it.
- Write no "label" on any step; code writes it.
- Write "dependsOn" only when the order matters and no reference already implies it (and on the branch steps of "if").`;

/** The planner prompt without its label fields. */
export const LEAN_PLANNER_SYSTEM = `${PLANNER_SYSTEM.replace(/,"label":"[^"]*"/g, '')}\n\n${OUTPUT_RULES}`;

/** Plan JSON without labels, so a plan shown back to the planner doesn't ask to be copied with them. */
export const planJson = (plan: Plan, lean: boolean): string =>
  JSON.stringify(plan, lean ? (key, value: unknown) => (key === 'label' ? undefined : value) : undefined);

/** A literal worth showing: not a reference, date symbol, template or record id. */
const literal = (v: unknown): v is string | number =>
  typeof v === 'number' || (typeof v === 'string' && v !== '' && !REF_RE.test(v) && !/^@|\{\{|^[a-z]+_\d+$/.test(v));
const clip = (s: string, n = 40): string => (s.length > n ? `${s.slice(0, n)}…` : s);
const values = (v: unknown): string[] => (Array.isArray(v) ? v : [v]).filter(literal).map(String);

/** Arguments that shape a call but don't say what it is about. */
const PAGING = new Set(['limit', 'offset']);
const COMPARE: Record<string, string> = { eq: '=', neq: 'is not', in: 'in', nin: 'not in', gt: '>', gte: '≥', lt: '<', lte: '≤', contains: 'contains', exists: 'exists' };

function actionLabel(step: Extract<PlanStep, { action: string }>, registry: Registry): string {
  const key = Object.entries(step.args ?? {}).flatMap(([k, v]) => (PAGING.has(k) || /Ids?$/.test(k) ? [] : values(v))).slice(0, 2);
  const name = registry.action(step.action)?.name ?? step.action;
  return [name, ...(key.length ? [clip(key.join(', '))] : [])].join(' · ') + (step.forEach ? ' (each)' : '');
}

export function stepLabel(step: PlanStep, registry: Registry): string {
  if ('action' in step) return actionLabel(step, registry);
  switch (step.op) {
    case 'filter': return clip(`Filter: ${(step.where ?? []).map((c) => [c.field, COMPARE[c.op] ?? c.op, c.op === 'exists' ? '' : values(c.value).join(', ')].filter(Boolean).join(' ')).join('; ')}`, 80);
    case 'exclude': return `Exclude matches by ${step.by}`;
    case 'intersect': return `Keep matches by ${step.by}`;
    case 'pick': return `Keep fields ${(step.fields ?? []).join(', ')}`;
    case 'dedupe': return `Remove duplicates by ${step.by}`;
    case 'sort': return `Sort by ${step.by}${step.dir === 'desc' ? ', highest first' : ''}`;
    case 'limit': return `Take the first ${step.n}`;
    case 'group_count': return `Count by ${step.by}`;
    case 'assign_round_robin': return `Assign ${step.as} in turn`;
    case 'if': return 'Check a condition';
    case 'replan': return 'Plan the next steps from the results';
    default: return String((step as { op?: unknown }).op);
  }
}

export const withLabels = (plan: Plan, registry: Registry): Plan =>
  ({ ...plan, steps: plan.steps.map((st) => ({ ...st, label: stepLabel(st, registry) })) });
