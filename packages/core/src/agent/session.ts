/** Session state and the compact, record-free context text shown to the models (D-20, CLAUDE.md rule 4). */
import type { ActionId, LedgerEntry, Plan, Registry, ResultHandle, SessionContext, StepResult } from '../types.ts';
import type { RefEnv } from '../plan/index.ts';

export function newSession(sessionId: string): SessionContext {
  return { sessionId, focus: {}, turnSummaries: [], ledger: [] };
}

export const nextTurnId = (s: SessionContext): string => `t${s.turnSummaries.length + 1}`;
export const planIdFor = (turnId: string): string => `p-${turnId}`;

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s);
export const summaryLine = (text: string, outcome: string): string => `${text ? `You: "${clip(text, 200)}"` : '[button]'} → ${clip(outcome, 160)}`;

/** The previous typed user message (button turns don't change it). */
export function previousUser(s: SessionContext): string | undefined {
  return s.lastUserMessage;
}

export const actionSteps = (plan: Plan): Extract<Plan['steps'][number], { action: ActionId }>[] =>
  plan.steps.flatMap((s) => ('action' in s ? [s] : []));

/** The plan the next turn builds on: a pending one, else the last executed one. */
export const basisPlan = (s: SessionContext): Plan | undefined => (s.pending && 'plan' in s.pending ? s.pending.plan : undefined) ?? s.lastPlan?.plan;

/** D-20: the basis plan's actions plus the state-changing actions of the modules it touched. */
export function expansionIds(s: SessionContext, registry: Registry): ActionId[] {
  const plan = basisPlan(s);
  if (!plan) return [];
  const ids = new Set<ActionId>();
  const moduleIds = new Set<string>();
  for (const step of actionSteps(plan)) {
    const def = registry.action(step.action);
    if (!def) continue;
    ids.add(def.id);
    moduleIds.add(def.moduleId);
  }
  for (const m of registry.modules()) if (moduleIds.has(m.id)) for (const a of m.actions) if (a.risk !== 'read') ids.add(a.id);
  return [...ids];
}

const lastTurnId = (s: SessionContext): string | undefined => (s.lastPlan?.executed ? s.lastPlan.planId.slice(2) : undefined);
const lastEntries = (s: SessionContext): LedgerEntry[] => s.ledger.filter((e) => e.turnId === lastTurnId(s));

/** `$last.<step>.created|updated` environment for the executor. */
export function lastEnv(s: SessionContext): NonNullable<RefEnv['last']> {
  const out: NonNullable<RefEnv['last']> = { created: {}, updated: {} };
  for (const e of lastEntries(s)) {
    (out.created[e.stepId] ??= []).push(...e.created.map((c) => c.id));
    (out.updated[e.stepId] ??= []).push(...e.updated.map((u) => u.id));
  }
  return out;
}

const ids = (xs: { id: string }[]): string => `${xs.slice(0, 10).map((x) => x.id).join(', ')}${xs.length > 10 ? ', …' : ''}`;

/** "step s1 created 3 records (ids…)": ids are fine for the planner, record data is not. */
export function ledgerSummary(s: SessionContext): string {
  return lastEntries(s).flatMap((e) => [
    ...(e.created.length ? [`step ${e.stepId} created ${e.created.length} records (${ids(e.created)})`] : []),
    ...(e.updated.length ? [`step ${e.stepId} updated ${e.updated.length} records (${ids(e.updated)})`] : []),
  ]).join('\n');
}

const labels = (plan: Plan): string => plan.steps.map((st) => st.label).join('; ');

/** Compact context for triage; `detail` adds the plan JSON and ledger for the planner on follow-ups. */
export function contextBlock(s: SessionContext, detail: boolean): string {
  const lines: string[] = [];
  const turns = s.turnSummaries.slice(-4);
  if (turns.length) lines.push(`Recent turns:\n${turns.map((t) => `- ${t}`).join('\n')}`);
  const p = s.pending;
  if (p?.kind === 'confirm') lines.push(`PENDING confirmation for plan "${p.plan.intent}" (steps: ${labels(p.plan)})`);
  if (p?.kind === 'clarify') lines.push(`The assistant asked: "${p.question}"${p.options?.length ? ` Options: ${p.options.join(' | ')}` : ''}`);
  if (!p && s.lastPlan?.executed) lines.push(`Last executed plan: "${s.lastPlan.plan.intent}" (steps: ${labels(s.lastPlan.plan)})`);
  if (detail) {
    if (p && 'plan' in p && p.plan) lines.push(`PENDING plan (not executed):\n${JSON.stringify(p.plan)}`);
    else if (s.lastPlan?.executed) lines.push(`EXECUTED plan:\n${JSON.stringify(s.lastPlan.plan)}\nLedger:\n${ledgerSummary(s) || '(no records changed)'}`);
    const focus = Object.entries(s.focus).map(([e, v]) => `${e}: ${v.slice(0, 10).join(', ')}`);
    if (focus.length) lines.push(`Recently referenced ids:\n${focus.join('\n')}`);
  }
  return lines.length ? lines.join('\n') : '(first turn)';
}

/** Facts for the summary model: counts and ≤3 preview rows only. */
export function renderResults(plan: Plan, results: Record<string, StepResult>): string {
  return plan.steps.map((st) => {
    const r = results[st.id];
    const h: ResultHandle | undefined = r?.handle;
    const bits = [`status ${r?.status ?? 'pending'}`];
    if (h) bits.push(`count ${h.count}${h.total === undefined ? '' : ` of ${h.total} total`}${h.truncated ? ' (incomplete: not every match was processed)' : ''}`, `preview ${JSON.stringify(h.preview.slice(0, 3))}`);
    if (r?.error) bits.push(`error: ${r.error.message}`);
    if (r?.skippedBecause) bits.push(`skipped: ${r.skippedBecause}`);
    if (r?.unchanged) bits.push('unchanged: already in the requested state');
    const failed = r?.items?.filter((i) => i.status === 'failed') ?? [];
    if (failed.length) bits.push(`${failed.length} items failed: ${[...new Set(failed.map((i) => i.error?.message))].slice(0, 3).join('; ')}`);
    return `- ${st.label}: ${bits.join(', ')}`;
  }).join('\n');
}
