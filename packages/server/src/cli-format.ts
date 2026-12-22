/** Pure text formatting and input mapping for the CLI. */
import { USEFUL_EVENT_KINDS, type AgentEvent, type StepResult, type TraceSpan, type TurnInput } from '@askai/core';

/** What the next typed line answers. */
export type Prompt = { kind: 'confirm'; planId: string } | { kind: 'clarify'; options: string[] } | undefined;

export const promptText = (p: Prompt): string => (p?.kind === 'confirm' ? 'Confirm? [y/N] ' : '> ');

export const promptAfter = (current: Prompt, e: AgentEvent): Prompt => {
  if (e.kind === 'plan' && e.needsConfirmation) return { kind: 'confirm', planId: e.planId };
  if (e.kind === 'clarify') return { kind: 'clarify', options: e.options ?? [] };
  return current;
};

/**
 * A typed line → turn input. At a confirmation: y confirms, n or empty cancels, anything else is sent as text
 * (edit-by-reply, DESIGN §5). At a clarification, an option number stands for that option's text.
 */
export function toInput(line: string, prompt: Prompt): TurnInput | undefined {
  const text = line.trim();
  if (prompt?.kind === 'confirm') {
    const decision = /^y(es)?$/i.test(text) ? 'yes' : /^(no?)?$/i.test(text) ? 'no' : undefined;
    if (decision) return { confirm: { planId: prompt.planId, decision } };
  }
  if (!text) return undefined;
  const option = prompt?.kind === 'clarify' && /^\d+$/.test(text) ? prompt.options[Number(text) - 1] : undefined;
  return { text: option ?? text };
}

const numbered = (items: string[]): string[] => items.map((s, i) => `  ${i + 1}. ${s}`);
const row = (r: Record<string, unknown>): string => Object.values(r).filter((v) => typeof v !== 'object').slice(0, 4).join(' · ');

function stepLine(r: StepResult, label: string): string {
  if (r.status === 'skipped') return `  - ${label} · skipped${r.skippedBecause ? `: ${r.skippedBecause}` : ''}`;
  const failedItems = r.items?.filter((i) => i.status === 'failed') ?? [];
  const count = r.items ? `${r.items.length - failedItems.length}/${r.items.length}` : r.handle ? String(r.handle.count) : '';
  const error = r.error?.message ?? failedItems[0]?.error?.message;
  const bits = [label, count, r.unchanged ? 'already done' : '', error ?? ''].filter(Boolean);
  return `  ${r.status === 'failed' || failedItems.length ? '✗' : '✓'} ${bits.join(' · ')}`;
}

/** Lines to print for one event; triage and trace events print nothing. */
export function formatEvent(e: AgentEvent): string[] {
  switch (e.kind) {
    case 'plan': return [
      `Plan: ${e.plan.intent}`,
      ...numbered(e.plan.steps.map((s) => s.label)),
      ...(e.confirmation?.preview.flatMap((p) => [`Will change ${p.count} for "${p.label}"`, ...p.examples.map((x) => `    ${row(x)}`)]) ?? []),
    ];
    case 'step': return [stepLine(e.result, e.label)];
    case 'clarify': return [e.question, ...numbered(e.options ?? [])];
    case 'unsupported': return [e.message, ...(e.nearest.length ? [`Closest actions: ${e.nearest.map((a) => a.name).join(', ')}`] : [])];
    case 'final': return [e.message, ...(e.summary.failed || e.summary.skipped ? [`(${e.summary.done} done, ${e.summary.failed} failed, ${e.summary.skipped} skipped)`] : [])];
    case 'error': return [`Error: ${e.message}`];
    default: return [];
  }
}

export const isUseful = (e: AgentEvent): boolean => (USEFUL_EVENT_KINDS as readonly string[]).includes(e.kind);

/** One line per turn. Tokens in include cached ones. */
export function footer(spans: readonly TraceSpan[], ttfurMs: number | undefined, totalMs: number): string {
  const llm = spans.filter((s) => s.kind === 'llm');
  const sum = (f: (s: TraceSpan) => number | undefined): number => llm.reduce((n, s) => n + (f(s) ?? 0), 0);
  const tokensIn = sum((s) => (s.inputTokens ?? 0) + (s.cacheReadTokens ?? 0) + (s.cacheWriteTokens ?? 0));
  return [
    `model calls ${llm.length}`,
    `tokens ${tokensIn} in / ${sum((s) => s.outputTokens)} out`,
    `cost $${sum((s) => s.costUsd).toFixed(5)}`,
    `TTFUR ${ttfurMs === undefined ? '-' : `${Math.round(ttfurMs)} ms`}`,
    `total ${Math.round(totalMs)} ms`,
  ].join(' · ');
}
