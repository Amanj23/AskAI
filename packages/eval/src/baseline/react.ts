/**
 * Baselines (ASSUMPTIONS A-05, ARCHITECTURE-OPTIONS Option 1): one strong model in a ReAct loop with native tool use,
 * over the same retriever, handlers, store and confirmation policy as the agent.
 *   B0  = top-40 tools, raw tool results, no caching. (Raw records in the prompt are the point of this baseline.)
 *   B0+ = top-20 tools, results cut to 10 rows plus the total count (A-05), 3 KB max, tools + system cached.
 *
 * How it maps onto AgentEvents (no plan DSL, so):
 *  - Confirmation: before running a model reply's calls, its writes go to `confirmationFor`; if flagged, the turn ends
 *    with a plan card built from those pending calls. "Bulk" counts calls of one action within the request, so
 *    earlier calls may already have run. An approved action is not asked about again in that request.
 *    "Compensating" is not detected (there is no earlier plan to compare with).
 *  - Unsupported: an explicit `report_unsupported` tool, the counterpart of the planner's structured verdict.
 *  - Clarify: a reply with no tool call that ends with "?", in a request where nothing was written.
 *  - Plan vs answer: the runner decides from whether a write ran.
 */
import { z } from 'zod';
import type Anthropic from '@anthropic-ai/sdk';
import {
  ActionError, confirmationFor, costUsd, toZonedIso,
  type ActionDef, type ActionId, type AgentEvent, type Plan, type Registry, type TurnInput,
} from '@askai/core';
import type { Runtime } from '@askai/server/runtime';
import type { Stopwatch, System } from '../runner/run.ts';
import type { ReplyBlock, ToolModel, ToolResponse } from './model.ts';

export const VARIANTS = {
  b0: { k: 40, cache: false, maxRows: Infinity, maxChars: Infinity },
  b0plus: { k: 20, cache: true, maxRows: 10, maxChars: 3000 },
} as const;
export type Variant = keyof typeof VARIANTS;

export const MAX_ITERATIONS = 15;
const UNSUPPORTED = 'report_unsupported';
const toolName = (id: ActionId): string => id.replace('.', '_');
const actionId = (name: string): ActionId => name.replace('_', '.') as ActionId;

type ToolUse = Extract<ReplyBlock, { type: 'tool_use' }>;
type ToolResult = Anthropic.ToolResultBlockParam;

export function toTool(a: ActionDef): Anthropic.Tool {
  const schema = z.toJSONSchema(a.input, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
  delete schema.$schema;
  return {
    name: toolName(a.id),
    description: `${a.name}. ${a.description}${a.useWhen ? ` Use when: ${a.useWhen}` : ''}`,
    input_schema: schema as Anthropic.Tool.InputSchema,
  };
}

const unsupportedTool: Anthropic.Tool = {
  name: UNSUPPORTED,
  description: 'Call this instead of any other tool when the platform has no action that can do the request.',
  input_schema: { type: 'object', properties: { reason: { type: 'string' } }, required: ['reason'] },
};

/** B0+ result trimming: at most `maxRows` per list (with the total kept), then a hard character cap. */
export function trimResult(value: unknown, maxRows: number, maxChars: number): string {
  const cut = (v: unknown): unknown => (Array.isArray(v) && v.length > maxRows ? { rows: v.slice(0, maxRows), totalRows: v.length } : v);
  const top = Array.isArray(value) || !value || typeof value !== 'object'
    ? cut(value)
    : Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cut(v)]));
  const json = JSON.stringify(top) ?? 'null';
  return json.length > maxChars ? `${json.slice(0, maxChars)}…[truncated]` : json;
}

const systemPrompt = (rt: Runtime): string => {
  const clock = rt.store.clock;
  const weekday = clock.now().toLocaleDateString('en-US', { weekday: 'long', timeZone: clock.timeZone });
  return `You are "Ask AI", an assistant that completes tasks in a business platform by calling tools.
Now: ${weekday} ${toZonedIso(clock.now(), clock.timeZone)} (${clock.timeZone}). Weeks run Monday to Sunday.
The user is ${rt.makeContext().actor.name}.
- Look up ids with tools; never invent ids, names or emails.
- "Draft" creates drafts and never sends.
- The application itself asks the user to approve destructive, bulk and external actions, so call the tool instead of asking permission.
- If you need information only the user has, ask one question and end your reply with it. Otherwise never end with a question or an offer.
- If no tool can do the request, call ${UNSUPPORTED}.
- When done, say briefly what was done, with counts, and what failed.`;
};

interface Request {
  id: string;
  tools: Anthropic.Tool[];
  iterations: number;
  /** Successful or pending calls per action, for the bulk rule. */
  writes: Map<ActionId, number>;
  approved: Set<ActionId>;
  wrote: boolean;
  done: number;
  failed: number;
}

/** Turn and tool-call ids repeat across system instances; this keeps their idempotency keys apart on a shared store. */
let instances = 0;

/** The B0/B0+ baseline: a native tool-use loop over retrieved actions, on the same runtime and store as B1. */
export function createReactSystem(rt: Runtime, opts: { model: ToolModel; modelId: string; variant: Variant }): System {
  const v = VARIANTS[opts.variant];
  const registry = rt.registry as unknown as Registry;
  const system = systemPrompt(rt);
  const instance = ++instances;
  const messages: Anthropic.MessageParam[] = [];
  const used = new Set<ActionId>();
  let pending: { planId: string; calls: ToolUse[]; actions: ActionId[] } | undefined;
  let req: Request | undefined;
  let previous = '';
  let turns = 0;
  let spans = 0;

  async function toolsFor(query: string): Promise<Anthropic.Tool[]> {
    const hits = await rt.retriever.retrieve(query, { k: v.k });
    // Tools already used stay defined, so the history remains valid.
    const ids = [...new Set([...hits.map((h) => h.id), ...used])];
    return [...ids.flatMap((id) => { const a = registry.action(id); return a ? [toTool(a)] : []; }), unsupportedTool];
  }

  const skipped = (calls: ToolUse[], why: string): ToolResult[] =>
    calls.map((c) => ({ type: 'tool_result', tool_use_id: c.id, is_error: true, content: why }));

  async function runCall(r: Request, call: ToolUse, emit: (e: AgentEvent) => void): Promise<ToolResult> {
    const t0 = performance.now();
    const def = registry.action(actionId(call.name));
    let content: string;
    let error: ActionError | undefined;
    try {
      if (!def) throw new ActionError('NOT_FOUND', `unknown tool ${call.name}`);
      used.add(def.id);
      const parsed = def.input.safeParse(call.input);
      if (!parsed.success) throw new ActionError('VALIDATION', parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; '));
      const out = await def.handler(parsed.data, rt.makeContext(def.risk === 'read' ? undefined : `react${instance}:${r.id}:${call.id}`));
      content = trimResult(out, v.maxRows, v.maxChars);
      r.done++;
      if (def.risk !== 'read') r.wrote = true;
    } catch (e) {
      error = e instanceof ActionError ? e : new ActionError('INTERNAL', e instanceof Error ? e.message : String(e));
      content = `${error.code}: ${error.message}`;
      r.failed++;
    }
    emit({
      kind: 'step', turnId: r.id, label: def?.name ?? call.name,
      result: { stepId: call.id, status: error ? 'failed' : 'done', attempts: 1, ms: performance.now() - t0, ...(error && { error }) },
    });
    return { type: 'tool_result', tool_use_id: call.id, content, ...(error && { is_error: true }) };
  }

  /** Run one reply's calls in order, or hold them all behind a confirmation card. Returns true when held. */
  async function act(r: Request, calls: ToolUse[], emit: (e: AgentEvent) => void): Promise<boolean> {
    const writes = calls.flatMap((c) => {
      const def = registry.action(actionId(c.name));
      return def && def.risk !== 'read' ? [{ call: c, def }] : [];
    });
    for (const w of writes) r.writes.set(w.def.id, (r.writes.get(w.def.id) ?? 0) + 1);
    const ask = writes.filter((w) => !r.approved.has(w.def.id));
    const planId = `p-${r.id}-${r.iterations}`;
    const plan: Plan = { intent: 'Pending tool calls', steps: ask.map((w, i) => ({ id: `s${i + 1}`, action: w.def.id, args: w.call.input as Record<string, unknown>, label: w.def.name })) };
    const writeTargets = Object.fromEntries(ask.map((w, i) => [`s${i + 1}`, r.writes.get(w.def.id)!]));
    const request = ask.length ? confirmationFor({ plan, planId, registry, writeTargets }) : null;
    if (request) {
      pending = { planId, calls, actions: request.reasons.map((x) => ask[Number(x.stepId.slice(1)) - 1]!.def.id) };
      emit({ kind: 'plan', turnId: r.id, planId, plan, needsConfirmation: true, confirmation: request });
      return true;
    }
    const results: ToolResult[] = [];
    for (const c of calls) results.push(await runCall(r, c, emit));
    messages.push({ role: 'user', content: results });
    return false;
  }

  const final = (r: Request, message: string, emit: (e: AgentEvent) => void, failed = r.failed): void =>
    emit({ kind: 'final', turnId: r.id, message, summary: { done: r.done, failed, skipped: 0, pending: 0 } });

  async function loop(r: Request, emit: (e: AgentEvent) => void): Promise<void> {
    while (r.iterations < MAX_ITERATIONS) {
      r.iterations++;
      const startMs = Date.now();
      const res: ToolResponse = await opts.model.create({ model: opts.modelId, system, tools: r.tools, messages: [...messages], maxTokens: 2500, cache: v.cache });
      emit({
        kind: 'trace', turnId: r.id,
        span: {
          traceId: r.id, spanId: `${r.id}.${++spans}`, name: 'llm.baseline', kind: 'llm', startMs, durationMs: res.durationMs,
          model: res.model, ...res.usage, costUsd: costUsd(res.model, res.usage),
        },
      });
      messages.push({ role: 'assistant', content: res.content });
      const calls = res.content.filter((b): b is ToolUse => b.type === 'tool_use');
      const text = res.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n').trim();

      const no = calls.find((c) => c.name === UNSUPPORTED);
      if (no) {
        messages.push({ role: 'user', content: skipped(calls, 'The user was told.') });
        const reason = (no.input as { reason?: unknown }).reason;
        return emit({ kind: 'unsupported', turnId: r.id, message: typeof reason === 'string' ? reason : text, nearest: [] });
      }
      if (!calls.length) {
        if (!r.wrote && text.endsWith('?')) return emit({ kind: 'clarify', turnId: r.id, question: text });
        return final(r, text, emit);
      }
      if (await act(r, calls, emit)) return;
    }
    // The last reply's results are in the history, so the next turn can continue from them.
    final(r, `I stopped after ${MAX_ITERATIONS} steps without finishing.`, emit, r.failed + 1);
  }

  async function reply(input: TurnInput, emit: (e: AgentEvent) => void): Promise<void> {
    if ('confirm' in input) {
      const p = pending;
      const r = req;
      if (!p || !r || p.planId !== input.confirm.planId) {
        return emit({ kind: 'final', turnId: `t${turns}`, message: 'There is nothing waiting for confirmation.', summary: { done: 0, failed: 0, skipped: 0, pending: 0 } });
      }
      pending = undefined;
      if (input.confirm.decision === 'no') {
        messages.push({ role: 'user', content: skipped(p.calls, 'Not run: the user cancelled.') });
        messages.push({ role: 'assistant', content: 'Cancelled.' });
        return final(r, 'Cancelled — the pending change was not made.', emit);
      }
      for (const id of p.actions) r.approved.add(id);
      // act() counts these calls again, which is harmless: the action is now approved.
      if (!(await act(r, p.calls, emit))) await loop(r, emit);
      return;
    }
    const held: ReplyBlock[] = pending ? skipped(pending.calls, 'Not run: the user replied instead of approving.') : [];
    pending = undefined;
    messages.push({ role: 'user', content: [...held, { type: 'text', text: input.text }] });
    const tools = await toolsFor([previous, input.text].filter(Boolean).join(' '));
    previous = input.text;
    req = { id: `t${++turns}`, tools, iterations: 0, writes: new Map(), approved: new Set(), wrote: false, done: 0, failed: 0 };
    await loop(req, emit);
  }

  return {
    async turn(input, emit) {
      try {
        await reply(input, emit);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        emit({ kind: 'error', turnId: `t${turns}`, message });
        emit({ kind: 'final', turnId: `t${turns}`, message: `Something went wrong: ${message}`, summary: { done: 0, failed: 1, skipped: 0, pending: 0 } });
      }
    },
  };
}

export const watchedModel = (model: ToolModel, watch: Stopwatch): ToolModel => ({
  async create(r) {
    const res = await model.create(r);
    watch.replayed(res);
    return res;
  },
});
