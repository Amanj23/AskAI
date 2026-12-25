/**
 * Plays one scenario against one system on a fresh runtime and records what happened:
 * expectations per turn, store assertions at the end, and timing/usage per request (A-01, A-04, A-06, A-20).
 */
import type { ActionId, AgentDeps, AgentEvent, LlmClient, Registry, Retriever, TraceSpan, TurnInput } from '@askai/core';
import { USEFUL_EVENT_KINDS } from '@askai/core';
import { createRuntime, type Runtime } from '@askai/server/runtime';
import type { Store } from '@askai/store';
import { checkAssertions } from '../scenarios/assertions.ts';
import type { Scenario } from '../scenarios/schema.ts';
import { createTraceLog, type TraceLog } from './traces.ts';
import { addScores, checkTurn, emptyScore, scoreTurn, type Call, type FailureType, type Score, type Stamped } from './expect.ts';

export interface System {
  turn(input: TurnInput, emit: (e: AgentEvent) => void): Promise<void>;
}

/** Wall clock plus the recorded duration of replayed model calls, so replay runs report the recorded latency. */
export interface Stopwatch {
  now(): number;
  replayed(r: { replayed?: boolean; durationMs: number }): void;
}

export function createStopwatch(): Stopwatch {
  let offset = 0;
  return { now: () => performance.now() + offset, replayed: (r) => { if (r.replayed) offset += r.durationMs; } };
}

export const watched = (client: LlmClient, watch: Stopwatch): LlmClient => ({
  async complete(req) {
    const r = await client.complete(req);
    watch.replayed(r);
    return r;
  },
});

export interface RunnerOptions {
  retriever: Retriever;
  llm(s: Scenario, run: number): LlmClient;
  /** Defaults to the agent itself (B1). */
  system?: (rt: Runtime, ctx: { scenario: Scenario; run: number; watch: Stopwatch }) => System;
  models?: AgentDeps['models'];
  config?: AgentDeps['config'];
  /** Write one JSONL execution trace per scenario-run into this directory (R-55). Off when absent. */
  traceDir?: string;
}

export interface Usage { llmCalls: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; costUsd: number }

/** One occurrence of a stage inside a request: a model call (by purpose), retrieval, preview or execution. */
export interface StageSample {
  stage: string;
  ms: number;
  /** Set for priced model calls only. */
  usage?: Omit<Usage, 'llmCalls'>;
}

const SPAN_STAGES: Record<string, string> = { retrieve: 'retrieval', preview: 'preview', execute: 'execution' };

export function stageSamples(spans: TraceSpan[]): StageSample[] {
  return spans.flatMap((s) => {
    const stage = s.kind === 'llm' ? s.name.replace(/^llm\./, '') : SPAN_STAGES[s.name];
    if (!stage) return [];
    const recorded = s.attrs?.recordedMs;
    const usage = s.costUsd === undefined ? undefined : {
      inputTokens: s.inputTokens ?? 0, outputTokens: s.outputTokens ?? 0,
      cacheReadTokens: s.cacheReadTokens ?? 0, cacheWriteTokens: s.cacheWriteTokens ?? 0, costUsd: s.costUsd,
    };
    return [{ stage, ms: s.durationMs + (typeof recorded === 'number' ? recorded : 0), ...(usage ? { usage } : {}) }];
  });
}

/** One typed user message, including the button clicks that complete it. */
export interface RequestRecord extends Usage {
  turn: number;
  kind: 'message' | 'edit';
  /** null when no useful event arrived. */
  ttfurMs: number | null;
  timeToPlanMs: number | null;
  e2eMs: number;
  /** Time from the confirm click to done (A-20). */
  confirmMs: number | null;
  /** Triage route; absent for systems without triage. */
  route?: string;
  path: 'fast' | 'planner' | 'react' | 'none';
  stages?: StageSample[];
}

export interface ScenarioRun {
  id: string;
  category: Scenario['category'];
  tags?: string[];
  run: number;
  passed: boolean;
  failures: string[];
  /** Type of the first failure; absent when the run passed. */
  failureType?: FailureType;
  /** The scenario's typed messages, in order. */
  request?: string[];
  /** What the scenario checks: its notes' first sentence. */
  checks?: string;
  /** Action-selection and parameter counts summed over the turns (R-42). */
  scores?: Score;
  /** Which system ran it (b1, b0, b0plus); set by the CLI. */
  system?: string;
  requests: RequestRecord[];
}

interface Exchange { events: Stamped[]; start: number; ms: number; confirm: boolean }

/** Observe the resolved arguments of every handler call without touching the core. */
function recording(registry: Registry<Store>, calls: Call[], trace?: TraceLog): Registry<Store> {
  type Def = ReturnType<Registry<Store>['actions']>[number];
  const wrapped = new Map<ActionId, Def>();
  const wrap = (def: Def): Def => {
    let w = wrapped.get(def.id);
    if (!w) {
      w = { ...def, handler: (input, ctx) => {
        calls.push({ actionId: def.id, args: structuredClone(input) });
        trace?.call(def.id);
        return def.handler(input, ctx);
      } };
      wrapped.set(def.id, w);
    }
    return w;
  };
  return {
    modules: () => registry.modules(),
    action: (id) => { const d = registry.action(id); return d && wrap(d); },
    actions: () => registry.actions().map(wrap),
    entityCard: (e) => registry.entityCard(e),
    refLabel: (field, id, ctx) => registry.refLabel?.(field, id, ctx),
  };
}

const card = (x: Exchange): Extract<AgentEvent, { kind: 'plan' }> | undefined =>
  x.events.map((s) => s.e).find((e): e is Extract<AgentEvent, { kind: 'plan' }> => e.kind === 'plan' && e.needsConfirmation);

const MAX_CARDS = 3;

function requestRecord(turn: number, kind: RequestRecord['kind'], xs: Exchange[]): RequestRecord {
  const first = xs[0]!;
  const events = xs.flatMap((x) => x.events);
  const spans: TraceSpan[] = events.flatMap(({ e }) => (e.kind === 'trace' && e.span.kind === 'llm' ? [e.span] : []));
  const sum = (f: (s: TraceSpan) => number | undefined): number => spans.reduce((n, s) => n + (f(s) ?? 0), 0);
  const at = (match: (k: AgentEvent['kind']) => boolean): number | null => {
    const hit = first.events.find((s) => match(s.e.kind));
    return hit ? hit.at - first.start : null;
  };
  const route = events.map((s) => s.e).find((e) => e.kind === 'triage');
  const names = new Set(spans.map((s) => s.name));
  const confirms = xs.filter((x) => x.confirm);
  return {
    turn, kind,
    ttfurMs: at((k) => (USEFUL_EVENT_KINDS as readonly string[]).includes(k)),
    timeToPlanMs: at((k) => k === 'plan'),
    e2eMs: xs.reduce((n, x) => n + x.ms, 0),
    confirmMs: confirms.length ? confirms.reduce((n, x) => n + x.ms, 0) : null,
    ...(route?.kind === 'triage' ? { route: route.route } : {}),
    path: names.has('llm.planner') || names.has('llm.replan') ? 'planner' : names.has('llm.triage') ? 'fast' : names.has('llm.baseline') ? 'react' : 'none',
    llmCalls: spans.filter((s) => s.costUsd !== undefined).length,
    inputTokens: sum((s) => s.inputTokens),
    outputTokens: sum((s) => s.outputTokens),
    cacheReadTokens: sum((s) => s.cacheReadTokens),
    cacheWriteTokens: sum((s) => s.cacheWriteTokens),
    costUsd: sum((s) => s.costUsd),
    stages: stageSamples(events.flatMap(({ e }) => (e.kind === 'trace' ? [e.span] : []))),
  };
}

/** Plays one scenario run on a fresh store: each turn through the agent (confirming when asked), then every check. */
export async function runScenario(s: Scenario, run: number, opts: RunnerOptions): Promise<ScenarioRun> {
  const watch = createStopwatch();
  const calls: Call[] = [];
  const failures: string[] = [];
  const requests: RequestRecord[] = [];
  const outcomes: string[] = [];
  let scores = emptyScore();
  let scored = 0;
  let turnFrom = 0;
  const trace = opts.traceDir === undefined ? undefined : createTraceLog(() => watch.now());
  let failureType: FailureType | undefined;
  try {
    const rt = await createRuntime({
      seed: s.seed, now: s.now, faults: s.faults, retriever: opts.retriever, llm: watched(opts.llm(s, run), watch),
      ...(opts.models ? { models: opts.models } : {}), ...(opts.config ? { config: opts.config } : {}),
      decorateRegistry: (r) => recording(r, calls, trace),
    });
    const session = opts.system ? undefined : rt.newSession(`${s.id}#${run}`);
    const system: System = opts.system?.(rt, { scenario: s, run, watch }) ?? { turn: (input, emit) => rt.turn(session!, input, emit) };
    const base = { hash: rt.store.hash(), outbox: rt.store.outbox.count() };

    const exchange = async (turn: number, input: TurnInput): Promise<Exchange> => {
      const events: Stamped[] = [];
      const start = watch.now();
      trace?.input(turn, input);
      await system.turn(input, (e) => { events.push({ e, at: watch.now() }); trace?.event(e); });
      return { events, start, ms: watch.now() - start, confirm: 'confirm' in input };
    };

    for (const [i, turn] of s.turns.entries()) {
      const tag = `turn ${i + 1}`;
      const from = calls.length;
      turnFrom = from;
      const first = await exchange(i + 1, { text: turn.user });
      const all = [first];
      let current = [first];
      let kind: RequestRecord['kind'] = 'message';
      let last = first;
      let pending = card(first);
      let decision = turn.expect.confirm ?? 'yes';
      for (let n = 0; pending && n < MAX_CARDS; n++) {
        if (decision === 'yes' || decision === 'no') {
          last = await exchange(i + 1, { confirm: { planId: pending.planId, decision } });
          current.push(last);
        } else {
          // An edit reply is a new typed message, so it counts as its own request.
          requests.push(requestRecord(i + 1, kind, current));
          last = await exchange(i + 1, { text: decision });
          current = [last];
          kind = 'edit';
        }
        all.push(last);
        decision = 'yes';
        pending = card(last);
      }
      if (pending) {
        failureType ??= 'behaviour';
        failures.push(`${tag}: still asking for confirmation after ${MAX_CARDS} replies`);
      }
      requests.push(requestRecord(i + 1, kind, current));

      const seen = { expect: turn.expect, first: first.events, events: all.flatMap((x) => x.events), calls: calls.slice(from), registry: rt.registry };
      const checked = checkTurn(seen);
      scores = addScores(scores, scoreTurn(seen, checked.outcome));
      scored = i + 1;
      outcomes.push(checked.outcome);
      failureType ??= checked.failureType;
      failures.push(...checked.failures.map((f) => `${tag}: ${f}`));
    }
    const broken = checkAssertions(s.assertions, rt.store, base, outcomes).filter((r) => !r.ok);
    if (broken.length) failureType ??= 'state';
    failures.push(...broken.map((r) => `assertion ${r.index + 1}: ${r.detail}`));
  } catch (e) {
    failureType ??= 'crash';
    failures.push(`run crashed: ${e instanceof Error ? e.message : String(e)}`);
    // turns the crash kept from being checked count as misses, not as absent
    s.turns.slice(scored).forEach((turn, i) => {
      scores = addScores(scores, scoreTurn({ expect: turn.expect, events: [], calls: i === 0 ? calls.slice(turnFrom) : [] }, 'none'));
    });
  }
  trace?.end(failures.length === 0, failureType);
  trace?.write(opts.traceDir!, s.id, run);
  const request = s.turns.flatMap((t) => ('user' in t && typeof t.user === 'string' ? [t.user] : []));
  const checks = (s.notes.split(/(?<=\.)\s/)[0] ?? s.notes).slice(0, 240);
  return { id: s.id, category: s.category, ...(s.tags ? { tags: s.tags } : {}), run, passed: failures.length === 0, failures, ...(failureType ? { failureType } : {}), requests, request, checks, scores };
}
