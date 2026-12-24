/**
 * Execution traces (R-55): one JSONL file per scenario-run, a line per input, handler call, agent event and trace span,
 * in the order they happened. Step results keep ids, counts and error codes only: no record data or preview rows, and
 * none of the text written from them (plan args, labels, questions, replies).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentEvent, TurnInput } from '@askai/core';

export interface TraceLog {
  input(turn: number, input: TurnInput): void;
  /** A handler was entered; reads made while previewing show up only here. */
  call(actionId: string): void;
  event(e: AgentEvent): void;
  end(passed: boolean, failureType?: string): void;
  /** Writes `<id>.run<n>.jsonl` under `dir` and returns its path. */
  write(dir: string, id: string, run: number): string;
}

export function createTraceLog(now: () => number): TraceLog {
  const t0 = now();
  const lines: Record<string, unknown>[] = [];
  /** Step id → action id or operator, from the latest plan that had the step. */
  const sources = new Map<string, string>();
  let turn = 0;
  const add = (type: string, fields: Record<string, unknown>): void => {
    lines.push({ seq: lines.length + 1, turn, atMs: Math.round(now() - t0), type, ...fields });
  };

  const fieldsOf = (e: AgentEvent): Record<string, unknown> => {
    switch (e.kind) {
      case 'triage': return { route: e.route, ms: e.ms };
      case 'plan': return {
        planId: e.planId, needsConfirmation: e.needsConfirmation,
        steps: e.plan.steps.map((s) => {
          const source = 'action' in s ? s.action : s.op;
          sources.set(s.id, source);
          return { id: s.id, source, ...('action' in s && s.forEach ? { forEach: s.forEach } : {}) };
        }),
      };
      case 'step': {
        const r = e.result;
        const h = r.handle;
        return {
          stepId: r.stepId, source: sources.get(r.stepId), status: r.status, attempts: r.attempts, ms: r.ms,
          ...(h ? { count: h.count, ids: h.ids, ...(h.total !== undefined ? { total: h.total } : {}), ...(h.truncated ? { truncated: true } : {}) } : {}),
          ...(r.items ? { items: r.items.map((i) => ({ key: i.key, status: i.status, ...(i.id ? { id: i.id } : {}), ...(i.error ? { code: i.error.code } : {}) })) } : {}),
          ...(r.error ? { code: r.error.code } : {}),
          ...(r.skippedBecause ? { skippedBecause: r.skippedBecause } : {}),
          ...(r.unchanged ? { unchanged: true } : {}),
        };
      }
      case 'clarify': return { options: e.options?.length ?? 0 };
      case 'unsupported': return { nearest: e.nearest.map((n) => n.id) };
      case 'final': return { summary: e.summary };
      case 'error': return { message: e.message.slice(0, 200) };
      case 'trace': {
        const s = e.span;
        return {
          name: s.name, kind: s.kind, spanId: s.spanId, ms: s.durationMs,
          ...(s.kind === 'llm' ? { purpose: s.name.replace(/^llm\./, ''), model: s.model, inputTokens: s.inputTokens, outputTokens: s.outputTokens,
            cacheReadTokens: s.cacheReadTokens, cacheWriteTokens: s.cacheWriteTokens, costUsd: s.costUsd } : {}),
          ...(s.attempt !== undefined ? { attempt: s.attempt } : {}),
          ...(s.attrs ? { attrs: s.attrs } : {}),
        };
      }
    }
  };

  return {
    input(n, input) {
      turn = n;
      add('input', 'text' in input ? { text: input.text } : { confirm: input.confirm });
    },
    call: (actionId) => add('call', { actionId }),
    event: (e) => add(e.kind, fieldsOf(e)),
    end: (passed, failureType) => add('result', { passed, ...(failureType ? { failureType } : {}) }),
    write(dir, id, run) {
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `${id}.run${run}.jsonl`);
      writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
      return file;
    },
  };
}
