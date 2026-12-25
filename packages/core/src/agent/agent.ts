/** Agent turn orchestrator (DECISIONS D-25; DESIGN §1). Core never names a module or an action: selection is retrieval + models. */
import { z } from 'zod';
import type {
  ActionId, AgentEvent, Clock, HandlerContext, LedgerEntry, LlmClient, LlmRequest, Plan, Registry, SessionContext, StepOutcome, StepResult, TraceSpan,
} from '../types.ts';
import { carryOver, execute, type ChangeRecorder, type ExecuteResult } from '../exec/executor.ts';
import { normalizeRecordRefs, validatePlan } from '../plan/index.ts';
import { confirmationFor } from '../policy/confirm.ts';
import type { Retriever } from '../retrieval/index.ts';
import { splitClauses } from '../retrieval/retriever.ts';
import { createTracer, loadPricing, type Pricing, type Tracer } from '../trace/index.ts';
import { ungroundedNumbers } from './ground.ts';
import { COMPACT_NOTE, renderActionsCompact } from './compact.ts';
import { readTemplate } from './templates.ts';
import { clarifyOptions, clarifyQuestion, MAX_OPTIONS, PROMPT_OPTIONS } from './options.ts';
import { LEAN_PLANNER_SYSTEM, planJson, withLabels } from './lean.ts';

/** Longest triage plan the fast path runs without the planner: up to two lookups, then the action (D-35). */
export const MAX_DIRECT_STEPS = 3;
/** Planner candidates with `smallPrompt`: the smallest k that keeps the dev set's recall at k=20. */
export const SMALL_PLANNER_K = 15;
/** Planner candidates for a request of MULTI_PART_CLAUSES or more parts (D-56): each part needs its own actions. */
export const MULTI_PART_K = 25;
export const MULTI_PART_CLAUSES = 4;
/** How often the planner may ask for more actions (`need_actions`) before the request is reported as unsupported. */
export const MAX_ACTION_REQUESTS = 2;
/** Candidates retrieved for each such request. */
export const REQUESTED_ACTIONS_K = 15;
import { ANSWER_KIND_NOTE, PLANNER_SYSTEM, SUMMARY_SYSTEM, TRIAGE_SYSTEM, answerPlannerOutput, moduleDirectory, answerPlannerSchema, plannerOutput, renderActions, renderEntityCards, triageOutput, type TriageOutput } from './prompts.ts';
import { actionSteps, contextBlock, expansionIds, lastEnv, newSession, nextTurnId, planIdFor, previousUser, renderResults, stepOutcomes, summaryLine } from './session.ts';

export type TurnInput = { text: string } | { confirm: { planId: string; decision: 'yes' | 'no' } };
export interface AgentDeps {
  registry: Registry; retriever: Retriever; llm: LlmClient; clock: Clock;
  models: { fast: string; strong: string };
  makeContext(idempotencyKey?: string): HandlerContext;
  recordChanges: ChangeRecorder;
  pricing?: Pricing; traceSink?: (s: TraceSpan) => void;
  config?: {
    bulkThreshold?: number; triageK?: number; plannerK?: number; maxRepairs?: number; maxReplans?: number;
    /** Experimental: compact action cards for the planner, and `smallPlannerK` candidates instead of `plannerK`. */
    smallPrompt?: boolean; smallPlannerK?: number;
    /** Experimental: state the result of a simple read plan from a template, without the summary call. */
    readTemplates?: boolean;
    /** Experimental: the planner writes no step labels or prose; code builds the labels. */
    leanPlan?: boolean;
  };
}

interface Turn {
  s: SessionContext; id: string; text: string; planId: string; tr: Tracer; llm: LlmClient;
  ids: ActionId[]; ended: boolean; outcome: string;
  /** Replaces the answer in the turn summary, so a templated list doesn't carry all its names into later prompts. */
  note?: string; say(e: AgentEvent): void;
}
type Msg = LlmRequest['messages'][number];
/** Outcome of gate(): run the plan from these results, or the preview rejected it, or the turn ended (ask / confirm). */
type Gated = { resume: Record<string, StepResult> } | { invalid: string[] } | { ended: true };
type Accepted = { plan: Plan; resume: Record<string, StepResult> };
const ZERO = { done: 0, failed: 0, skipped: 0, pending: 0 };
const TRIAGE_SCHEMA = z.toJSONSchema(triageOutput) as Record<string, unknown>;
const PLANNER_SCHEMA = z.toJSONSchema(plannerOutput) as Record<string, unknown>;
const uniq = <T>(xs: T[]): T[] => [...new Set(xs)];
const resumeFrom = (handles: Record<string, StepResult['handle']>): Record<string, StepResult> =>
  Object.fromEntries(Object.entries(handles).map(([stepId, handle]) => [stepId, { stepId, status: 'done' as const, handle, attempts: 0, ms: 0 }]));

/** Builds the agent: one `turn()` per user message, streaming events from retrieval to the final answer. */
export function createAgent(deps: AgentDeps): { turn(session: SessionContext, input: TurnInput, emit: (e: AgentEvent) => void): Promise<void>; newSession(id: string): SessionContext } {
  const { registry, retriever, clock, models } = deps;
  const { triageK = 8, maxRepairs = 1, maxReplans = 1, smallPrompt = false, smallPlannerK = SMALL_PLANNER_K, readTemplates = false, leanPlan = false } = deps.config ?? {};
  const plannerK = smallPrompt ? smallPlannerK : (deps.config?.plannerK ?? 20);
  const basePlanner = leanPlan ? LEAN_PLANNER_SYSTEM : PLANNER_SYSTEM;
  const sizedPlanner = smallPrompt ? `${basePlanner}\n\n${COMPACT_NOTE}` : basePlanner;
  const plannerSystem = readTemplates ? `${sizedPlanner}\n\n${ANSWER_KIND_NOTE}` : sizedPlanner;
  const plannerSchema = readTemplates ? (z.toJSONSchema(answerPlannerSchema) as Record<string, unknown>) : PLANNER_SCHEMA;
  const plannerParser = readTemplates ? answerPlannerOutput : plannerOutput;
  // candidates past the top SMALL_PLANNER_K are mostly lookups and look-alikes: their cards are brief (D-59)
  const triageSystem = `${TRIAGE_SYSTEM}\n\n${moduleDirectory(registry)}`;
  const plannerActions = smallPrompt ? (r: Registry, ids: string[]) => renderActionsCompact(r, ids, smallPlannerK) : renderActions;
  const pricing = deps.pricing ?? loadPricing();
  // the weekday lets the model count to a named day ("before Friday") without working it out from the date
  const now = (): string => `${clock.now().toLocaleDateString('en-US', { weekday: 'long', timeZone: clock.timeZone })} ${clock.now().toLocaleString('sv-SE', { timeZone: clock.timeZone })} (${clock.timeZone})`;

  async function ask(t: Turn, purpose: LlmRequest['purpose'], model: string, system: string, messages: Msg[], schema: Record<string, unknown> | undefined, maxTokens: number): Promise<unknown> {
    const r = await t.llm.complete({
      model, system, messages, maxTokens, purpose, ...(schema ? { outputSchema: schema } : {}),
      ...(schema === plannerSchema ? { onPartialJson: () => undefined } : {}),
    });
    if (r.json !== undefined) return r.json;
    try { return JSON.parse(r.text); } catch { return r.text; }
  }

  async function candidates(t: Turn, query: string, k: number, moduleHints?: string[]): Promise<ActionId[]> {
    const hits = await t.tr.span('retrieve', 'retrieval', () => retriever.retrieve(query, { k, ...(moduleHints?.length ? { moduleHints } : {}) }), { k });
    return uniq([...hits.map((h) => h.id), ...expansionIds(t.s, registry)]);
  }

  const fail = (t: Turn, message: string): void => t.say({ kind: 'final', turnId: t.id, message, summary: { ...ZERO, failed: 1 } });

  /** Every model-written plan passes through here before it is validated. */
  async function normalized(t: Turn, written: Plan): Promise<Plan> {
    const { plan, rewritten } = normalizeRecordRefs(written, registry);
    if (rewritten.length) await t.tr.span('plan.normalized', 'agent', async () => undefined, { refs: rewritten });
    return plan;
  }

  /* ---------------- triage ---------------- */
  async function triage(t: Turn): Promise<TriageOutput> {
    const t0 = performance.now();
    const user = `CONTEXT\n${contextBlock(t.s, false)}\n\nAVAILABLE ACTIONS\n${renderActions(registry, t.ids)}\n\nNOW: ${now()}\n\nUSER: ${t.text}`;
    const parsed = triageOutput.safeParse(await ask(t, 'triage', models.fast, triageSystem, [{ role: 'user', content: user }], TRIAGE_SCHEMA, 800));
    const out: TriageOutput = parsed.success ? parsed.data : { route: 'complex', searchQuery: t.text };
    t.say({ kind: 'triage', turnId: t.id, route: out.route, ms: performance.now() - t0 });
    return out;
  }

  /* ---------------- planner (also used for replans) ---------------- */
  function askUser(t: Turn, question: string, missing: string[], options?: string[]): void {
    const prev = t.s.pending && 'plan' in t.s.pending ? t.s.pending.plan : undefined;
    t.s.pending = { kind: 'clarify', planId: t.planId, ...(prev ? { plan: prev } : {}), question, ...(options ? { options } : {}), missing };
    t.say({ kind: 'clarify', turnId: t.id, question, ...(options ? { options } : {}) });
  }

  /**
   * The planner asked for actions and never produced a usable reply: pass on a question it asked (a `question` field,
   * or text ending in "?"), else say honestly what could not be found.
   */
  function notFound(t: Turn, raw: unknown, query: string, found: ActionId[]): void {
    const asked = typeof raw === 'object' && raw !== null ? (raw as { question?: unknown }).question : raw;
    const question = [asked, query].find((x): x is string => typeof x === 'string' && x.trim().endsWith('?'));
    if (question) return askUser(t, question.trim(), []);
    const nearest = found.slice(0, 3).flatMap((id) => registry.action(id) ?? []).map((a) => ({ id: a.id, name: a.name }));
    t.say({ kind: 'unsupported', turnId: t.id, message: `I can't find an action for this in the platform: ${query.trim().replace(/[.\s]+$/, '')}.`, nearest });
  }

  async function planner(t: Turn, o: { detail: boolean; purpose: 'planner' | 'replan'; extra?: string }, check: (plan: Plan) => Promise<Gated>): Promise<Accepted | undefined> {
    const { s } = t;
    const build = (): Msg[] => {
      const cards = uniq(t.ids.flatMap((id) => registry.action(id)?.entity ?? [])).flatMap((e) => registry.entityCard(e) ?? []);
      const pending = s.pending?.kind === 'clarify' ? s.pending : undefined;
      const clarify = pending ? `CLARIFICATION\nOriginal request: ${previousUser(s) ?? '(unknown)'}\nQuestion asked: ${pending.question}\nUser's answer: ${t.text}\n\n` : '';
      const user = `CONTEXT\n${contextBlock(s, o.detail, leanPlan)}\n\n${o.extra ? `${o.extra}\n\n` : ''}${clarify}ENTITY CARDS\n${renderEntityCards(cards)}\n\nAVAILABLE ACTIONS\n${plannerActions(registry, t.ids)}\n\nNOW: ${now()}\n\nUSER: ${t.text}`;
      return [{ role: 'user', content: user }];
    };
    const call = (purpose: LlmRequest['purpose'], messages: Msg[]): Promise<unknown> => ask(t, purpose, models.strong, plannerSystem, messages, plannerSchema, 2500);
    let msgs = build();
    let raw = await call(o.purpose, msgs);
    let out = plannerParser.safeParse(raw).data;
    // the latest request for more actions, and what retrieval found for it
    let wanted: { query: string; found: ActionId[] } | undefined;
    for (let repairs = 0, requests = 0; ;) {
      if (out?.type === 'need_actions') {
        if (requests >= MAX_ACTION_REQUESTS) return void notFound(t, raw, out.query, wanted?.found ?? []);
        requests++;
        wanted = { query: out.query, found: await candidates(t, out.query, REQUESTED_ACTIONS_K) };
        t.ids = uniq([...t.ids, ...wanted.found]);
        msgs = build();
        raw = await call(o.purpose, msgs);
        out = plannerParser.safeParse(raw).data;
        continue;
      }
      if (out?.type === 'clarify') {
        askUser(t, out.question, out.missing, out.options);
        return undefined;
      }
      if (out?.type === 'unsupported') {
        const nearest = out.nearest.flatMap((id) => registry.action(id as ActionId) ?? []).map((a) => ({ id: a.id, name: a.name }));
        t.say({ kind: 'unsupported', turnId: t.id, message: out.reason, nearest });
        return undefined;
      }
      let errors = ['The response was not a valid plan, clarify or unsupported JSON object.'];
      if (out?.type === 'plan') {
        const written = out.plan as unknown as Plan;
        const plan = await normalized(t, leanPlan ? withLabels(written, registry) : written);
        const v = validatePlan(plan, registry);
        if (v.ok) {
          // a plan the preview rejects (ids are only known once the reads ran) gets the same repair round
          const g = await check(plan);
          if ('resume' in g) return { plan, resume: g.resume };
          if ('ended' in g) return undefined;
          errors = g.invalid;
        } else errors = v.errors.map((e) => `${e.stepId ? `${e.stepId}: ` : ''}${e.message}`);
      }
      if (repairs >= maxRepairs) {
        if (wanted && !out) return void notFound(t, raw, wanted.query, wanted.found);
        fail(t, `I couldn't build a valid plan: ${errors.join('; ')}`);
        return undefined;
      }
      repairs++;
      msgs = [...msgs, { role: 'assistant', content: JSON.stringify(raw) }, { role: 'user', content: `Your plan failed validation:\n${errors.map((e) => `- ${e}`).join('\n')}\nReturn the corrected JSON.` }];
      raw = await call('repair', msgs);
      out = plannerParser.safeParse(raw).data;
    }
  }

  /* ---------------- preview + policy; see Gated ---------------- */
  const execOpts = (t: Turn) => ({ registry, clock, turnId: t.id, planId: t.planId, keyScope: t.s.sessionId, makeContext: deps.makeContext, recordChanges: deps.recordChanges, retry: { max: 2, backoffMs: 100 }, last: lastEnv(t.s) });

  async function gate(t: Turn, plan: Plan, resume?: Record<string, StepResult>): Promise<Gated> {
    const pv = await t.tr.span('preview', 'agent', () => execute(plan, { ...execOpts(t), readsOnly: true, ...(resume ? { resume } : {}) }));
    // A replan step reached during the preview must fire again in the real run, so it never counts as done.
    for (const st of plan.steps) if ('op' in st && st.op === 'replan') delete pv.results[st.id];
    if (pv.status === 'invalid') return { invalid: (pv.validationErrors ?? []).map((e) => e.message) };
    if (pv.clarify) {
      const c = pv.clarify;
      const step = actionSteps(plan).find((st) => st.id === c.stepId);
      const entity = step && registry.action(step.action)?.entity;
      const card = entity ? registry.entityCard(entity) : undefined;
      const ctx = deps.makeContext();
      const options = clarifyOptions(c.options.slice(0, MAX_OPTIONS), card, {
        timeZone: clock.timeZone, refLabel: (field, id) => registry.refLabel?.(field, id, ctx),
      });
      const question = clarifyQuestion(c.label, c.count, options.length, card);
      t.s.pending = {
        kind: 'clarify', planId: t.planId, plan, question, ...(options.length ? { options } : {}), missing: [c.stepId],
        ...(options.length > PROMPT_OPTIONS ? { promptOptions: options.slice(0, PROMPT_OPTIONS) } : {}),
      };
      t.say({ kind: 'clarify', turnId: t.id, question, ...(options.length ? { options } : {}) });
      return { ended: true };
    }
    const compensatingSteps = actionSteps(plan).filter((st) => JSON.stringify([st.args, st.forEach]).includes('$last.')).map((st) => st.id);
    const handles = Object.fromEntries(Object.entries(pv.results).flatMap(([id, r]) => (r.status === 'done' && r.handle ? [[id, r.handle]] : [])));
    const request = await t.tr.span('policy', 'policy', async () => confirmationFor({
      plan, planId: t.planId, registry, writeTargets: pv.writeTargets ?? {}, previewHandles: handles, compensatingSteps,
      ...(deps.config?.bulkThreshold !== undefined ? { bulkThreshold: deps.config.bulkThreshold } : {}),
    }));
    if (request) {
      t.s.pending = { kind: 'confirm', planId: t.planId, plan, request, readResults: handles };
      t.say({ kind: 'plan', turnId: t.id, planId: t.planId, plan, needsConfirmation: true, confirmation: request });
      return { ended: true };
    }
    t.say({ kind: 'plan', turnId: t.id, planId: t.planId, plan, needsConfirmation: false });
    return { resume: pv.results };
  }

  /* ---------------- execute, replan, answer ---------------- */
  async function run(t: Turn, first: Plan, first0: Record<string, StepResult>): Promise<void> {
    let plan = first;
    let resume = first0;
    const keyRevision: Record<string, number> = {};
    let r: ExecuteResult;
    const ledger: LedgerEntry[] = [];
    // kept across replans; a rewritten step (new key revision) does not overwrite what its predecessor did
    const outcomes = new Map<string, StepOutcome>();
    for (let replans = 0; ; replans++) {
      for (const done of Object.values(resume)) if (done.status === 'done') t.say({ kind: 'step', turnId: t.id, result: done, label: plan.steps.find((st) => st.id === done.stepId)?.label ?? done.stepId });
      const current = plan;
      r = await t.tr.span('execute', 'agent', () => execute(current, {
        ...execOpts(t), resume, keyRevision,
        onStep: (res) => t.say({ kind: 'step', turnId: t.id, result: res, label: current.steps.find((st) => st.id === res.stepId)?.label ?? res.stepId }),
      }));
      ledger.push(...r.ledger);
      t.s.ledger.push(...r.ledger);
      for (const o of stepOutcomes(current, r.results, registry, lastEnv(t.s))) outcomes.set(`${o.stepId}:${keyRevision[o.stepId] ?? 0}`, o);
      if (r.status === 'invalid') return fail(t, `I couldn't run that plan: ${(r.validationErrors ?? []).map((e) => e.message).join('; ')}`);
      if (r.status !== 'needs_replan' || replans >= maxReplans) break;
      const extra = `REPLAN: ${r.replan?.reason ?? ''}\nCurrent plan:\n${planJson(plan, leanPlan)}\nResults so far (count + preview only):\n${renderResults(plan, r.results)}\nReturn the complete revised plan; keep the ids of steps that are already done.`;
      const previous = plan;
      const done = r.results;
      let rewritten: string[] = [];
      const next = await planner(t, { detail: true, purpose: 'replan', extra }, (revised) => {
        const carried = carryOver(previous, done, revised, registry);
        rewritten = carried.rewritten;
        return gate(t, revised, carried.resume);
      });
      if (!next) return;
      for (const id of rewritten) keyRevision[id] = replans + 1;
      plan = next.plan; resume = next.resume;
    }
    const message = await answer(t, plan, r.results);
    const counts = { ...ZERO };
    for (const st of plan.steps) {
      const status = r.results[st.id]?.status;
      if (status === 'done' || status === 'failed' || status === 'skipped') counts[status]++; else counts.pending++;
    }
    commit(t, plan, r.results, ledger, [...outcomes.values()]);
    t.say({ kind: 'final', turnId: t.id, message, summary: counts });
  }

  async function answer(t: Turn, plan: Plan, results: Record<string, StepResult>): Promise<string> {
    // One action, or lookups then one action (the fast-path shape, D-35): the answer is a template about that action.
    const lookupsOk = isDirectShape(plan) && plan.steps.slice(0, -1).every((st) => results[st.id]?.status === 'done');
    const only = plan.steps.length === 1 || lookupsOk ? plan.steps[plan.steps.length - 1]! : undefined;
    // the template suits a write ("Task created: tsk_…"); for a read the user wants the content, so it gets a summary (D-40)
    const isWrite = only !== undefined && 'action' in only && (registry.action(only.action)?.risk ?? 'read') !== 'read';
    const res = only && isWrite && 'action' in only ? results[only.id] : undefined;
    if (only && res?.status === 'done' && !res.unchanged && !res.handle?.truncated && !res.items?.some((i) => i.status === 'failed')) {
      const h = res.handle;
      const row = h?.preview[0];
      const detail = !h ? '' : h.kind === 'record' ? ` ${[h.ids[0], typeof (row?.name ?? row?.title) === 'string' ? `(${String(row?.name ?? row?.title)})` : ''].filter(Boolean).join(' ')}` : h.kind === 'list' ? ` ${h.count} result${h.count === 1 ? '' : 's'}.` : '';
      return `${only.label}: done.${detail}`;
    }
    // the plan's shape cannot tell "list these" from "what do they add up to", so the planner must have said which
    const stated = plan.answer === 'count' || plan.answer === 'list';
    const templated = readTemplates && stated ? readTemplate(plan, results, registry) : undefined;
    if (templated) { t.note = templated.note; return templated.message; }
    const facts = renderResults(plan, results);
    try {
      const out = await ask(t, 'summary', models.fast, SUMMARY_SYSTEM, [{ role: 'user', content: `REQUEST: ${t.text}\n\nRESULTS:\n${facts}` }], undefined, 500);
      // grounding check: an answer with a number that is not in the request or the results is replaced, not shown
      if (typeof out === 'string' && out.trim() && ungroundedNumbers(out, [t.text, facts]).length === 0) return out.trim();
    } catch { /* fall through to the plain report */ }
    return plainReport(plan, results);
  }

  /**
   * The fast path takes a triage plan only in the shape a direct request has (D-35): at most MAX_DIRECT_STEPS action
   * steps, every step before the last a read that finds exactly one record (expect "one"), a last step without forEach,
   * and no operators. Anything else goes to the planner.
   */
  function isDirectShape(plan: Plan): boolean {
    const steps = plan.steps;
    if (steps.length === 0 || steps.length > MAX_DIRECT_STEPS || steps.some((st) => !('action' in st))) return false;
    const last = steps[steps.length - 1]!;
    if ('forEach' in last && last.forEach !== undefined) return false; // one record acted on, not a list
    return steps.slice(0, -1).every((st) => 'action' in st && st.expect === 'one' && registry.action(st.action)?.risk === 'read');
  }

  /**
   * Triage said whether the request changes something (D-46). A fast-path plan that disagrees, e.g. only the lookup
   * for "cancel her task", goes to the planner. Unknown (field missing) → no check.
   */
  function matchesChanges(plan: Plan, changes: boolean | undefined): boolean {
    if (changes === undefined) return true;
    const writes = plan.steps.some((st) => 'action' in st && (registry.action(st.action)?.risk ?? 'read') !== 'read');
    return writes === changes;
  }

  /** Deterministic answer straight from the step results, used when no model summary can be trusted. */
  function plainReport(plan: Plan, results: Record<string, StepResult>): string {
    return plan.steps.map((st) => {
      const r = results[st.id];
      const failed = r?.items?.filter((i) => i.status === 'failed').length ?? 0;
      const detail = r?.status === 'failed' ? `: ${r.error?.message ?? 'failed'}`
        : r?.status === 'skipped' ? (r.skippedBecause ? ` (${r.skippedBecause})` : '')
        : r?.handle && r.handle.kind === 'list' ? ` (${r.handle.count}${r.handle.total === undefined ? '' : ` of ${r.handle.total}`}${r.handle.truncated ? ', incomplete' : ''})` : '';
      return `${st.label}: ${r?.unchanged ? 'already done' : (r?.status ?? 'pending')}${detail}${failed ? `, ${failed} failed` : ''}`;
    }).join('\n');
  }

  function commit(t: Turn, plan: Plan, results: Record<string, StepResult>, ledger: LedgerEntry[], outcomes: StepOutcome[]): void {
    const { s } = t;
    delete s.pending;
    s.lastPlan = { planId: planIdFor(t.id), plan, executed: true };
    s.lastOutcomes = outcomes;
    delete s.declined;
    for (const st of actionSteps(plan)) {
      const h = results[st.id]?.handle;
      const entity = registry.action(st.action)?.entity;
      if (st.expect === 'one' && h?.ids.length && entity) s.focus[entity] = h.ids;
    }
    const created: Record<string, string[]> = {};
    for (const e of ledger) for (const c of e.created) (created[c.entity] ??= []).push(c.id);
    Object.assign(s.focus, created);
  }

  async function confirm(t: Turn, decision: 'yes' | 'no', planId?: string): Promise<void> {
    const p = t.s.pending;
    if (p?.kind !== 'confirm' || (planId !== undefined && p.planId !== planId)) return t.say({ kind: 'final', turnId: t.id, message: 'There is nothing waiting for confirmation.', summary: ZERO });
    if (decision === 'no') {
      t.s.declined = { planId: p.planId, plan: p.plan, reads: stepOutcomes(p.plan, resumeFrom(p.readResults), registry, lastEnv(t.s)) };
      delete t.s.pending;
      return t.say({ kind: 'final', turnId: t.id, message: 'Cancelled — nothing was changed.', summary: ZERO });
    }
    delete t.s.pending; // an approval is used once, even if the run stops early (D-34)
    t.planId = p.planId;
    await run(t, p.plan, resumeFrom(p.readResults));
  }

  /**
   * The planner's candidates for a request it answered with a question, kept for the answer's turn (D-59): a short
   * reply ("use the default price") searched alone loses actions the original request needed.
   */
  const askedWith = new WeakMap<SessionContext, ActionId[]>();

  async function converse(t: Turn): Promise<void> {
    const { s, text } = t;
    const prev = previousUser(s);
    t.ids = await candidates(t, [prev, text].filter(Boolean).join('\n'), triageK);
    const tri = await triage(t);
    const done = (message: string): void => t.say({ kind: 'final', turnId: t.id, message, summary: ZERO });
    if (tri.route === 'smalltalk') return done(tri.answer ?? 'Hi! Tell me what you would like to do and I will take care of it.');
    // Triage sees only a few candidates. "Unsupported" while naming modules means the action may just not be among
    // them, so the planner decides with a wider search; with no module in sight it is answered here.
    if (tri.route === 'unsupported' && !tri.moduleHints?.length) {
      const nearest = t.ids.slice(0, 3).flatMap((id) => registry.action(id) ?? []).map((a) => ({ id: a.id, name: a.name }));
      return t.say({ kind: 'unsupported', turnId: t.id, message: tri.answer ?? 'That is not something I can do with the available actions.', nearest });
    }
    if (tri.route === 'confirm_reply' && s.pending?.kind === 'confirm' && tri.confirm) return confirm(t, tri.confirm);

    const direct = tri.route === 'direct' && tri.plan && s.pending?.kind !== 'clarify' && isDirectShape(tri.plan as unknown as Plan)
      && matchesChanges(tri.plan as unknown as Plan, tri.changes) ? tri.plan : undefined;
    if (direct) {
      const plan = await normalized(t, direct as unknown as Plan);
      const v = validatePlan(plan, registry);
      if (v.ok) {
        const g = await gate(t, plan);
        if ('resume' in g) return run(t, plan, g.resume);
        if ('ended' in g) return;
        // a fast-path plan the preview rejects (e.g. a wrong-entity id, D-43) goes to the planner instead of failing the turn
        await t.tr.span('triage.direct_rejected', 'agent', async () => undefined, { errors: g.invalid });
      } else {
        await t.tr.span('triage.direct_rejected', 'agent', async () => undefined, { errors: v.errors.map((e) => e.message) });
      }
    }

    const query = [prev, text, tri.searchQuery].filter(Boolean).join('\n');
    const k = smallPrompt && splitClauses(query).length >= MULTI_PART_CLAUSES ? Math.max(plannerK, MULTI_PART_K) : plannerK;
    const kept = s.pending?.kind === 'clarify' ? askedWith.get(s) ?? [] : [];
    t.ids = uniq([...await candidates(t, query, k, tri.moduleHints), ...kept]);
    askedWith.delete(s);
    const detail = tri.route === 'followup' || tri.route === 'clarify_reply' || tri.route === 'confirm_reply' || s.pending !== undefined || s.declined !== undefined;
    const next = await planner(t, { detail, purpose: 'planner' }, (p) => gate(t, p));
    if (s.pending?.kind === 'clarify') askedWith.set(s, t.ids);
    if (next) await run(t, next.plan, next.resume);
  }

  return {
    newSession,
    async turn(session, input, emit) {
      const id = nextTurnId(session);
      const tr = createTracer({ traceId: id, pricing, sink: (span) => { deps.traceSink?.(span); t.say({ kind: 'trace', turnId: id, span }); } });
      const t: Turn = {
        s: session, id, text: 'text' in input ? input.text : '', planId: planIdFor(id), tr, llm: tr.llm(deps.llm), ids: [], ended: false, outcome: '',
        say(e) {
          if (e.kind === 'final') { this.outcome = e.message; this.ended = true; }
          else if (e.kind === 'clarify') { this.outcome = `asked: ${e.question}`; this.ended = true; }
          else if (e.kind === 'unsupported') { this.outcome = e.message; this.ended = true; }
          else if (e.kind === 'plan' && e.needsConfirmation) { this.outcome = `awaiting confirmation for: ${e.plan.intent}`; this.ended = true; }
          try { emit(e); } catch { /* a broken listener must not break the turn */ }
        },
      };
      const declinedBefore = session.declined;
      try {
        if ('confirm' in input) { t.text = ''; await confirm(t, input.confirm.decision, input.confirm.planId); } else await converse(t);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        t.say({ kind: 'error', turnId: id, message });
        if (!t.ended) fail(t, `Something went wrong: ${message}`);
      } finally {
        session.turnSummaries.push(summaryLine(t.text, t.note ?? (t.outcome || 'no result')));
        if (t.text) {
          session.lastUserMessage = t.text;
          if (session.declined === declinedBefore) delete session.declined; // one typed turn only
        }
      }
    },
  };
}
