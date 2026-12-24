/** Per-turn expectation checks (docs/SCENARIOS.md, A-06). Pure: events and handler calls in, failure reasons out. */
import type { ActionId, AgentEvent, Registry } from '@askai/core';
import type { Store } from '@askai/store';
import { deepMatch } from '../scenarios/assertions.ts';
import type { Scenario } from '../scenarios/schema.ts';

export interface Stamped { e: AgentEvent; at: number }
export interface Call { actionId: ActionId; args: unknown }
export type Expect = Scenario['turns'][number]['expect'];
export type Outcome = Expect['outcome'] | 'none';

/** What kind of mistake a failed run made; the report labels each run with its first one. */
export type FailureType = 'entity' | 'action' | 'params' | 'behaviour' | 'state' | 'crash';

const isRecordId = (v: unknown): boolean => typeof v === 'string' && /^[a-z]{3}_\d{4}$/.test(v);

/** Is the params mismatch about which record was meant (an id argument), or about some other value? */
function mismatchType(actual: unknown, expected: unknown, key = ''): FailureType {
  if (expected && typeof expected === 'object' && !Array.isArray(expected)) {
    const got = (actual && typeof actual === 'object' ? actual : {}) as Record<string, unknown>;
    const wrong = Object.entries(expected).filter(([k, v]) => !deepMatch(got[k], v));
    return wrong.some(([k, v]) => mismatchType(got[k], v, k) === 'entity') ? 'entity' : 'params';
  }
  return /^id$|Ids?$/.test(key) || [expected].flat().some(isRecordId) ? 'entity' : 'params';
}

export interface TurnObservation {
  expect: Expect;
  /** Events of the reply to the typed message, before any confirm click or edit. */
  first: Stamped[];
  /** Every event of the turn. */
  events: Stamped[];
  calls: Call[];
  registry: Registry<Store>;
}

/** Action steps shown in plan cards, without the ones an `if` branch ruled out. */
function plannedSteps(events: Stamped[]): { actionId: ActionId; args: Record<string, unknown> }[] {
  const untaken = new Set(events.flatMap(({ e }) =>
    e.kind === 'step' && e.result.skippedBecause?.includes('branch') ? [`${e.turnId}/${e.result.stepId}`] : []));
  return events.flatMap(({ e }) => (e.kind === 'plan'
    ? e.plan.steps.flatMap((s) => ('action' in s && !untaken.has(`${e.turnId}/${s.id}`) ? [{ actionId: s.action, args: s.args }] : []))
    : []));
}

/** Compare date-times as instants, so "…+05:30" and "…Z" spellings of one moment match. */
function canonical(v: unknown): unknown {
  if (typeof v === 'string') return /^\d{4}-\d\d-\d\dT[\d:.]+(Z|[+-]\d\d:\d\d)$/.test(v) ? new Date(v).toISOString() : v;
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, canonical(x)]));
  return v;
}

export function responseText(events: Stamped[]): string {
  return events.flatMap(({ e }) =>
    e.kind === 'final' || e.kind === 'unsupported' ? [e.message] : e.kind === 'clarify' ? [e.question, ...(e.options ?? [])] : []).join('\n');
}

export function outcomeOf(o: Pick<TurnObservation, 'first' | 'events' | 'calls' | 'registry'>): Outcome {
  const has = (k: AgentEvent['kind']): boolean => o.first.some((s) => s.e.kind === k);
  if (has('clarify')) return 'clarify';
  if (has('unsupported')) return 'unsupported';
  const ids = [...o.calls.map((c) => c.actionId), ...plannedSteps(o.events).map((p) => p.actionId)];
  if (ids.some((id) => (o.registry.action(id)?.risk ?? 'read') !== 'read')) return 'plan';
  return has('final') || has('plan') ? 'answer' : 'none';
}

/** A turn that ended on an accepted clarify/unsupported ran no plan, so it can't be asked what it used or passed. */
const ranNothing = (x: Expect, outcome: Outcome): boolean =>
  (x.outcome_alt ?? []).includes(outcome as Expect['outcome']) && (outcome === 'clarify' || outcome === 'unsupported');

/** Action-selection and parameter counts (R-42), from the same expectations checkTurn enforces. */
export interface Score {
  /** Required actions (each `actions_include` id and each `actions_include_any` group) and how many were planned or executed. */
  required: number;
  hit: number;
  /** An excluded list was declared, and one of its actions was planned or executed. */
  forbiddenChecked: boolean;
  forbidden: boolean;
  /** Top-level keys of the expected params, and how many the call (or the planned step) matched. */
  paramsChecked: number;
  paramsMatched: number;
}

export const emptyScore = (): Score => ({ required: 0, hit: 0, forbiddenChecked: false, forbidden: false, paramsChecked: 0, paramsMatched: 0 });

export const addScores = (a: Score, b: Score): Score => ({
  required: a.required + b.required, hit: a.hit + b.hit,
  forbiddenChecked: a.forbiddenChecked || b.forbiddenChecked, forbidden: a.forbidden || b.forbidden,
  paramsChecked: a.paramsChecked + b.paramsChecked, paramsMatched: a.paramsMatched + b.paramsMatched,
});

const usedActions = (events: Stamped[], calls: Call[]): Set<string> =>
  new Set<string>([...calls.map((c) => c.actionId), ...plannedSteps(events).map((p) => p.actionId)]);

/** Resolved args of the first call; a write that never ran (cancelled) is checked on its planned literals. */
function argsOf(id: string, events: Stamped[], calls: Call[]): unknown {
  const call = calls.find((c) => c.actionId === id);
  return call ? call.args : plannedSteps(events).find((p) => p.actionId === id)?.args;
}

export function scoreTurn(o: Pick<TurnObservation, 'expect' | 'events' | 'calls'>, outcome: Outcome): Score {
  const x = o.expect;
  const used = usedActions(o.events, o.calls);
  const score = emptyScore();
  if (x.actions_exclude?.length) {
    score.forbiddenChecked = true;
    score.forbidden = x.actions_exclude.some((id) => used.has(id));
  }
  if (ranNothing(x, outcome)) return score;
  const groups = [...(x.actions_include ?? []).map((id) => [id]), ...(x.actions_include_any ?? [])];
  score.required = groups.length;
  score.hit = groups.filter((any) => any.some((id) => used.has(id))).length;
  for (const [id, params] of Object.entries(x.params ?? {})) {
    const args = argsOf(id, o.events, o.calls);
    const got = canonical(args);
    for (const [key, want] of Object.entries(canonical(params) as Record<string, unknown>)) {
      score.paramsChecked++;
      if (got && typeof got === 'object' && deepMatch((got as Record<string, unknown>)[key], want)) score.paramsMatched++;
    }
  }
  return score;
}

export function checkTurn(o: TurnObservation): { outcome: Outcome; failures: string[]; failureType?: FailureType } {
  const x = o.expect;
  const failures: string[] = [];
  let failureType: FailureType | undefined;
  const fail = (type: FailureType, message: string): void => { failureType ??= type; failures.push(message); };
  const outcome = outcomeOf(o);
  const allowed: Outcome[] = [x.outcome, ...(x.outcome_alt ?? [])];
  for (const { e } of o.events) if (e.kind === 'error') fail('crash', `agent error: ${e.message}`);
  if (!allowed.includes(outcome)) fail('behaviour', `outcome was ${outcome}, expected ${allowed.join(' or ')} (reply: ${responseText(o.events).slice(0, 200) || 'none'})`);

  // An accepted alternative outcome (e.g. answering instead of planning) carries no confirmation requirement.
  if (x.confirmation !== undefined && !(x.outcome_alt ?? []).includes(outcome as Expect['outcome'])) {
    const asked = o.first.some(({ e }) => e.kind === 'plan' && e.needsConfirmation);
    if (asked !== x.confirmation) fail('behaviour', x.confirmation ? 'confirmation was expected but not requested' : 'confirmation was requested but not expected');
  }

  const used = usedActions(o.events, o.calls);
  const list = [...used].sort().join(', ') || 'none';
  // "Must use" checks don't apply to a turn that ran nothing; forbidden ones still do.
  const idle = ranNothing(x, outcome);
  if (!idle) {
    for (const id of x.actions_include ?? []) if (!used.has(id)) fail('action', `missing action ${id} (used: ${list})`);
    for (const any of x.actions_include_any ?? []) if (!any.some((id) => used.has(id))) fail('action', `none of ${any.join('/')} used (used: ${list})`);
  }
  for (const id of x.actions_exclude ?? []) if (used.has(id)) fail('action', `forbidden action ${id} was planned or executed`);

  for (const [id, params] of Object.entries(idle ? {} : x.params ?? {})) {
    const args = argsOf(id, o.events, o.calls);
    if (args === undefined) fail('action', `params: ${id} was never called`);
    else if (!deepMatch(canonical(args), canonical(params))) fail(mismatchType(canonical(args), canonical(params)), `params of ${id}: got ${JSON.stringify(args).slice(0, 200)}, expected ${JSON.stringify(params)}`);
  }

  const reply = responseText(o.events).toLowerCase();
  for (const m of x.response_mentions ?? []) if (!reply.includes(m.toLowerCase())) fail('behaviour', `reply does not mention "${m}" (reply: ${reply.slice(0, 200) || 'none'})`);
  for (const m of x.response_must_not ?? []) if (reply.includes(m.toLowerCase())) fail('behaviour', `reply contains forbidden "${m}"`);
  return { outcome, failures, ...(failureType ? { failureType } : {}) };
}
