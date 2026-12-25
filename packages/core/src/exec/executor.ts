/** Plan executor (DESIGN §4.2, §5; DECISIONS D-15). Runs validated waves; core never touches a store or names an action. */
import { isDeepStrictEqual } from 'node:util';
import {
  ActionError, type ActionDef, type ActionErrorShape, type ActionStep, type Clock, type HandlerContext,
  type LedgerEntry, type Plan, type PlanStep, type Registry, type ResultHandle, type StepResult,
} from '../types.ts';
import { resolveArgs, resolveRef, runOp, toHandle, validatePlan, type PlanError, type RefEnv } from '../plan/index.ts';
import { wrapSingles } from './lists.ts';
import { idPrefix, wrongIdMessage } from '../plan/ids.ts';
import { getPath } from '../filter.ts';
import { followPages, needsAllRows } from './paging.ts';

export type Changes = Pick<LedgerEntry, 'created' | 'updated' | 'deleted' | 'external'>;
export type ChangeRecorder = <T>(fn: () => Promise<T>) => Promise<{ value: T; changes: Changes }>;

export interface ExecuteOptions {
  registry: Registry;
  clock: Clock;
  turnId: string;
  planId: string;
  /** Set apart this caller's idempotency keys from others on the same store: turn ids repeat across sessions. */
  keyScope?: string;
  makeContext(idempotencyKey?: string): HandlerContext;
  recordChanges: ChangeRecorder;
  onStep?(r: StepResult): void;
  retry?: { max: number; backoffMs: number };
  /** Preview mode: run reads and operators only; write steps and their dependents stay pending. */
  readsOnly?: boolean;
  /** Earlier results; steps that are 'done' are reused, not re-run. */
  resume?: Record<string, StepResult>;
  /** Steps rewritten by a replan after an earlier write ran under their id: they get their own idempotency key. */
  keyRevision?: Record<string, number>;
  last?: RefEnv['last'];
  maxConcurrency?: number;
  /** Overrides MAX_PAGED_ROWS (tests). */
  maxPagedRows?: number;
}

export interface ExecuteResult {
  status: 'done' | 'partial' | 'failed' | 'needs_replan' | 'needs_clarification' | 'preview' | 'invalid';
  results: Record<string, StepResult>;
  ledger: LedgerEntry[];
  validationErrors?: PlanError[];
  replan?: { after: string[]; reason: string };
  /** A lookup marked `expect: "one"` matched zero or several records: ask the user (DESIGN §4.2). */
  clarify?: { stepId: string; label: string; count: number; options: Record<string, unknown>[] };
  /** Preview: records each held write step would touch. */
  writeTargets?: Record<string, number>;
}

const NO_CHANGES = (): Changes => ({ created: [], updated: [], deleted: [], external: [] });
const UNCHANGED_KINDS = new Set(['patch', 'link', 'unlink', 'transition']);
function toShape(e: unknown): ActionErrorShape {
  if (e instanceof ActionError) return { code: e.code, message: e.message, retryable: e.retryable, ...(e.details ? { details: e.details } : {}) };
  return { code: 'INTERNAL', message: e instanceof Error ? e.message : String(e), retryable: false };
}

/** D-15: the error says the record is already as asked (a conflict, or a transition from a state to itself). */
function alreadySo(e: ActionErrorShape): boolean {
  if (e.code === 'CONFLICT') return true;
  const { from, to } = e.details ?? {};
  return e.code === 'INVALID_TRANSITION' && typeof from === 'string' && from === to;
}

/** Run `fn` over `xs` with at most `limit` in flight; results keep input order. */
async function mapLimit<T, R>(xs: T[], limit: number, fn: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(xs.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let i = next++; i < xs.length; i = next++) out[i] = await fn(xs[i]!, i);
  };
  await Promise.all(Array.from({ length: Math.min(limit, xs.length) }, worker));
  return out;
}

interface Outcome { ok: boolean; value?: unknown; error?: ActionErrorShape; attempts: number; unchanged?: boolean; truncated?: boolean; changes: Changes }

/** What a step does: everything but its wording (label, a replan's reason) and explicit ordering. */
function definition(step: PlanStep): Record<string, unknown> {
  const skip = new Set(['label', 'dependsOn', ...('op' in step && step.op === 'replan' ? ['reason'] : [])]);
  return Object.fromEntries(Object.entries(step).filter(([k, v]) => !skip.has(k) && v !== undefined));
}

/**
 * Which results of a replanned-away plan still hold for the revised one. Sharing a step id is not enough: the step
 * must be defined the same, and a read or operator must also have all its inputs carried over. A write that already
 * ran and is unchanged is never run again. `rewritten` lists steps whose id now names a different write.
 */
export function carryOver(prev: Plan, results: Record<string, StepResult>, next: Plan, registry: Registry): { resume: Record<string, StepResult>; rewritten: string[] } {
  const before = new Map(prev.steps.map((s) => [s.id, s]));
  const after = new Map(next.steps.map((s) => [s.id, s]));
  const { waves, deps } = validatePlan(next, registry);
  const isWrite = (s: PlanStep): boolean => 'action' in s && registry.action(s.action)?.risk !== 'read';
  const resume: Record<string, StepResult> = {};
  const rewritten: string[] = [];
  for (const id of waves.flat()) {
    const step = after.get(id)!;
    const old = before.get(id);
    const prior = results[id];
    if (!old || prior?.status !== 'done') continue;
    if (!isDeepStrictEqual(definition(old), definition(step))) {
      // same action and args over another list keeps its per-item keys, so finished items are not written twice
      if (isWrite(old) && 'action' in old && 'action' in step && (old.action !== step.action || !isDeepStrictEqual(old.args, step.args))) rewritten.push(id);
      continue;
    }
    const replanMarker = 'op' in step && step.op === 'replan'; // it has fired; firing again would stop the run
    if (!isWrite(step) && !replanMarker && (deps[id] ?? []).some((d) => !resume[d])) continue;
    resume[id] = prior;
  }
  return { resume, rewritten };
}

/** Runs a validated plan in dependency waves: reads in parallel, writes one at a time, a failed step skips only its dependents. */
export async function execute(plan: Plan, opts: ExecuteOptions): Promise<ExecuteResult> {
  const { registry, clock, turnId, onStep } = opts;
  const limit = opts.maxConcurrency ?? 4;
  const retry = opts.retry ?? { max: 0, backoffMs: 0 };
  const validation = validatePlan(plan, registry);
  if (!validation.ok) return { status: 'invalid', results: {}, ledger: [], validationErrors: validation.errors };

  const byId = new Map(plan.steps.map((s) => [s.id, s]));
  const results: Record<string, StepResult> = Object.fromEntries(plan.steps.map((s) => [s.id, { stepId: s.id, status: 'pending', attempts: 0, ms: 0 } satisfies StepResult]));
  const env: RefEnv = { steps: {}, ...(opts.last ? { last: opts.last } : {}) };
  const ledger: LedgerEntry[] = [];
  const writeTargets: Record<string, number> = {};
  const failedish = new Set<string>(); // failed, or skipped because of a failure
  let itemFailed = false; // some forEach item failed inside a step that stayed done
  const branchSkipped = new Set<string>();
  const held = new Set<string>(); // readsOnly: left pending
  const idErrors: PlanError[] = []; // preview: a held write's `id` resolved to another entity's id (D-43)
  /** Now that the reads have run, the ids a held write would get are known: each must be one of its entity's. */
  const checkHeldIds = (a: ActionStep, items: unknown[] | undefined): void => {
    const def = registry.action(a.action);
    const prefix = def ? idPrefix(registry, def.entity) : undefined;
    const raw = a.args?.id;
    if (!def || !prefix || typeof raw !== 'string' || !raw.startsWith('$')) return;
    let values: unknown[];
    try {
      if (raw.startsWith('$item')) values = (items ?? []).map((it) => (raw === '$item' ? it : getPath(it, raw.slice('$item.'.length))));
      else { const v = resolveRef(raw, env); values = Array.isArray(v) ? v : [v]; }
    } catch { return; }
    const wrong = values.find((v) => typeof v === 'string' && !v.startsWith(prefix));
    if (typeof wrong === 'string') idErrors.push({ stepId: a.id, code: 'WRONG_ID', message: wrongIdMessage(a.id, def.id, wrong, def.entity, prefix) });
  };
  let replan: ExecuteResult['replan'];
  let clarify: ExecuteResult['clarify'];
  // Writes are recorded one at a time: a recorder that diffs a shared audit log would mix up concurrent writes.
  let writeLock: Promise<unknown> = Promise.resolve();
  const record: ChangeRecorder = (fn) => { const run = writeLock.then(() => opts.recordChanges(fn)); writeLock = run.catch(() => undefined); return run; };

  const isWrite = (s: PlanStep): boolean => 'action' in s && registry.action(s.action)?.risk !== 'read';
  const finish = (r: StepResult): void => { results[r.stepId] = r; onStep?.(r); };

  async function callAction(def: ActionDef, step: ActionStep, item: unknown, key: string | undefined): Promise<Outcome> {
    let input: unknown;
    try {
      const parsed = def.input.safeParse(wrapSingles(def.input, resolveArgs(step.args, { ...env, ...(item !== undefined ? { item } : {}) }, clock)));
      if (!parsed.success) throw new ActionError('VALIDATION', parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; '));
      input = parsed.data;
    } catch (e) {
      return { ok: false, error: toShape(e instanceof ActionError ? e : new ActionError('VALIDATION', e instanceof Error ? e.message : String(e))), attempts: 1, changes: NO_CHANGES() };
    }
    for (let attempts = 1; ; attempts++) {
      try {
        const call = async (args: unknown = input): Promise<unknown> => def.handler(args as never, opts.makeContext(key));
        if (def.risk !== 'read') {
          const { value, changes } = await record(() => call());
          return { ok: true, value, attempts, changes };
        }
        // reads change nothing, so they skip the recorder and stay parallel
        let value = await call();
        let truncated = false;
        if (needsAllRows(plan, step.id)) {
          // a page that fails fails the whole read (and is retried with it): a partial list must not pass as complete
          ({ value, truncated } = await followPages(def, input, step.args.limit !== undefined, value, call, opts.maxPagedRows));
        }
        return { ok: true, value, attempts, truncated, changes: NO_CHANGES() };
      } catch (e) {
        const error = toShape(e);
        if (alreadySo(error) && UNCHANGED_KINDS.has(def.kind)) {
          // later steps may refer to the record ("$s1.id"), so keep its id as the result
          const id = (input as { id?: unknown } | null)?.id;
          return { ok: true, unchanged: true, attempts, changes: NO_CHANGES(), ...(typeof id === 'string' ? { value: { id } } : {}) };
        }
        if (error.retryable && def.idempotent && attempts <= retry.max) {
          await new Promise((res) => setTimeout(res, retry.backoffMs));
          continue;
        }
        return { ok: false, error, attempts, changes: NO_CHANGES() };
      }
    }
  }

  async function runAction(step: ActionStep, def: ActionDef): Promise<StepResult> {
    const revision = opts.keyRevision?.[step.id];
    const scope = opts.keyScope ? `${opts.keyScope}:` : '';
    const base = `${scope}${turnId}:${step.id}${revision ? `:r${revision}` : ''}`;
    const t0 = performance.now();
    const done = (r: Omit<StepResult, 'stepId' | 'ms'>): StepResult => ({ stepId: step.id, ms: performance.now() - t0, ...r });
    if (step.forEach === undefined) {
      const o = await callAction(def, step, undefined, base);
      if (!o.ok) return done({ status: 'failed', error: o.error!, attempts: o.attempts });
      if (def.risk !== 'read' && !o.unchanged) ledger.push({ turnId, stepId: step.id, actionId: def.id, idempotencyKey: base, ...o.changes });
      return done({ status: 'done', handle: markTruncated(step, toHandle(step.id, o.value), o.truncated), attempts: o.attempts, ...(o.unchanged ? { unchanged: true } : {}) });
    }
    let list: unknown[];
    try {
      const v = resolveRef(step.forEach, env);
      list = Array.isArray(v) ? v : v == null ? [] : [v];
    } catch (e) {
      return done({ status: 'failed', error: toShape(new ActionError('VALIDATION', e instanceof Error ? e.message : String(e))), attempts: 1 });
    }
    const outs = await mapLimit(list, limit, (item, i) => {
      const k = typeof item === 'object' && item !== null && typeof (item as { id?: unknown }).id === 'string' ? (item as { id: string }).id : String(i);
      return callAction(def, step, item, `${base}:${k}`).then((o) => ({ o, k }));
    });
    const items = outs.map(({ o, k }) => ({
      key: k, status: o.ok ? ('done' as const) : ('failed' as const), ...(o.error ? { error: o.error } : {}),
      ...(typeof (o.value as { id?: unknown } | undefined)?.id === 'string' ? { id: (o.value as { id: string }).id } : {}),
    }));
    const okOuts = outs.filter(({ o }) => o.ok);
    const attempts = outs.reduce((n, { o }) => n + o.attempts, 0);
    if (list.length > 0 && okOuts.length === 0) return done({ status: 'failed', error: items[0]!.error!, items, attempts });
    if (okOuts.length < outs.length) itemFailed = true;
    if (def.risk !== 'read' && okOuts.length > 0) {
      const merged = NO_CHANGES();
      for (const { o } of okOuts) for (const f of Object.keys(merged) as (keyof Changes)[]) (merged[f] as unknown[]).push(...o.changes[f]);
      ledger.push({ turnId, stepId: step.id, actionId: def.id, idempotencyKey: base, ...merged });
    }
    const handle = toHandle(step.id, okOuts.map(({ o }) => o.value).filter((v) => v !== undefined));
    return done({ status: 'done', handle: markTruncated(step, handle, outs.some(({ o }) => o.truncated)), items, attempts });
  }

  /** A list built from an incomplete list is incomplete too. */
  function markTruncated(step: PlanStep, handle: ResultHandle, own = false): ResultHandle {
    const inherited = (validation.deps[step.id] ?? []).some((d) => env.steps[d]?.truncated);
    return own || inherited ? { ...handle, truncated: true } : handle;
  }

  /** The branch an `if` did not take is skipped, also when the `if` itself is reused from a preview. */
  function skipUntaken(step: Extract<PlanStep, { op: 'if' }>, handle: StepResult['handle']): void {
    const taken = (handle?.data as { steps?: string[] } | undefined)?.steps ?? [];
    for (const id of [...step.then, ...(step.else ?? [])]) if (!taken.includes(id)) branchSkipped.add(id);
  }

  function runOperator(step: Extract<PlanStep, { op: string }>): StepResult {
    const t0 = performance.now();
    try {
      const handle = markTruncated(step, runOp(step, env, clock));
      if (step.op === 'replan') replan = { after: step.after, reason: step.reason };
      if (step.op === 'if') skipUntaken(step, handle);
      return { stepId: step.id, status: 'done', handle, attempts: 1, ms: performance.now() - t0 };
    } catch (e) {
      return { stepId: step.id, status: 'failed', error: toShape(e), attempts: 1, ms: performance.now() - t0 };
    }
  }

  async function runStep(step: PlanStep): Promise<void> {
    const prior = opts.resume?.[step.id];
    // an earlier plan may have read only the first page of a list that this one needs whole
    const short = prior?.handle?.total !== undefined && !prior.handle.truncated && needsAllRows(plan, step.id);
    if (prior?.status === 'done' && prior.handle && !short) {
      env.steps[step.id] = prior.handle;
      results[step.id] = prior;
      if ('op' in step && step.op === 'if') skipUntaken(step, prior.handle);
      return;
    }

    const deps = validation.deps[step.id] ?? [];
    const skip = (reason: string, failure: boolean): void => {
      if (failure) failedish.add(step.id); else branchSkipped.add(step.id);
      finish({ stepId: step.id, status: 'skipped', skippedBecause: reason, attempts: 0, ms: 0 });
    };
    const bad = deps.find((d) => failedish.has(d));
    if (bad) return skip(`depends on ${bad} (${results[bad]?.status === 'skipped' ? 'skipped' : 'failed'})`, true);
    // A replan's "after" only orders it: an untaken branch counts as settled, so the replan still fires.
    const replanOnly = 'op' in step && step.op === 'replan';
    const gone = replanOnly ? undefined : deps.find((d) => branchSkipped.has(d));
    if (branchSkipped.has(step.id) || gone) return skip(gone ? `depends on ${gone} (branch not taken)` : 'branch not taken', false);
    if (deps.some((d) => held.has(d)) || (opts.readsOnly && isWrite(step))) {
      held.add(step.id);
      if (isWrite(step)) {
        const a = step as ActionStep;
        let items: unknown[] | undefined;
        try { const v = a.forEach ? resolveRef(a.forEach, env) : undefined; items = Array.isArray(v) ? v : undefined; writeTargets[step.id] = items?.length ?? 1; } catch { writeTargets[step.id] = 1; }
        checkHeldIds(a, items);
      }
      return;
    }

    onStep?.({ stepId: step.id, status: 'running', attempts: 0, ms: 0 });
    let result: StepResult;
    if ('op' in step) result = runOperator(step);
    else {
      const def = registry.action(step.action)!;
      result = await runAction(step, def).catch((e: unknown) => ({ stepId: step.id, status: 'failed' as const, error: toShape(e), attempts: 1, ms: 0 }));
    }
    if (result.status === 'failed') failedish.add(step.id);
    if (result.handle) env.steps[step.id] = result.handle;
    finish(result);
    const h = result.handle;
    if ('action' in step && step.expect === 'one' && result.status === 'done' && h && h.count !== 1) {
      // every candidate row in memory, for the options shown to the user; a prompt never gets these
      const data = h.data as { items?: unknown } | unknown[] | undefined;
      const rows = Array.isArray(data) ? data : data?.items;
      clarify ??= { stepId: step.id, label: step.label, count: h.total ?? h.count, options: Array.isArray(rows) ? (rows as Record<string, unknown>[]) : h.preview };
    }
  }

  for (const wave of validation.waves) {
    await mapLimit(wave.map((id) => byId.get(id)!), limit, runStep);
    if (replan || clarify) break;
  }

  const all = Object.values(results);
  const base = { results, ledger };
  if (replan) return { ...base, status: 'needs_replan', replan };
  if (clarify) return { ...base, status: 'needs_clarification', clarify };
  const anyFailure = failedish.size > 0 || itemFailed;
  if (idErrors.length > 0) return { ...base, status: 'invalid', validationErrors: idErrors, writeTargets };
  if (!anyFailure && held.size > 0) return { ...base, status: 'preview', writeTargets };
  if (!anyFailure) return { ...base, status: 'done' };
  return { ...base, status: all.some((r) => r.status === 'done') ? 'partial' : 'failed' };
}
