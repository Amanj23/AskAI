/** Display helpers: pure, shared by the components and unit-tested. */
import type { ConfirmReason, StepResult, TraceSpan, TriageRoute } from '@askai/core';

export function formatMs(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(ms < 10000 ? 2 : 1)} s`;
}

export function formatCost(usd: number): string {
  if (usd === 0) return '$0';
  return usd < 0.0001 ? '<$0.0001' : `$${usd.toFixed(4)}`;
}

export function totals(spans: TraceSpan[]) {
  const out = { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 };
  for (const s of spans) {
    out.costUsd += s.costUsd ?? 0;
    if (s.kind !== 'llm') continue;
    out.calls++;
    out.input += s.inputTokens ?? 0;
    out.output += s.outputTokens ?? 0;
    out.cacheRead += s.cacheReadTokens ?? 0;
    out.cacheWrite += s.cacheWriteTokens ?? 0;
  }
  return out;
}

export type StepState = 'pending' | 'running' | 'done' | 'failed' | 'skipped' | 'unchanged';

export function stepState(result: StepResult | undefined): StepState {
  if (!result) return 'pending';
  return result.status === 'done' && result.unchanged ? 'unchanged' : result.status;
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** One readable line for a record preview: names and titles first, ids only as a last resort. */
export function rowText(row: Record<string, unknown>): string {
  const text = Object.entries(row)
    .filter(([k, v]) => (typeof v === 'string' || typeof v === 'number') && v !== '' && k !== 'id')
    .filter(([k]) => !/Id$/.test(k))
    .slice(0, 4)
    .map(([, v]) => String(v));
  return text.length ? text.join(', ') : String(row.id ?? 'record');
}

export function resultChip(result: StepResult): string {
  if (result.items) {
    const done = result.items.filter((i) => i.status === 'done').length;
    return `${done}/${result.items.length} items`;
  }
  const h = result.handle;
  if (!h || h.kind === 'none') return '';
  if (h.kind === 'list') return h.total === undefined ? plural(h.count, 'result') : `${h.count} of ${plural(h.total, 'result')}`;
  if (h.kind === 'scalar') {
    return typeof h.data === 'number' || typeof h.data === 'string'
      ? String(h.data)
      : String(h.count);
  }
  const row = h.preview[0];
  const name = row?.name ?? row?.title;
  return typeof name === 'string' ? name : (h.ids[0] ?? '1 record');
}

/** Swaps internal step ids ("s3") for the numbers shown on the card. */
export function withStepNumbers(text: string, stepIds: string[]): string {
  return text.replace(/\bs\d+\b/g, (id) => {
    const index = stepIds.indexOf(id);
    return index < 0 ? id : `step ${index + 1}`;
  });
}

export const REASON_TEXT: Record<ConfirmReason, string> = {
  destructive: 'Removes or cancels records; may not be reversible',
  external: 'Sends or publishes outside the business',
  bulk: 'Changes many records at once',
  compensating: 'Changes what an earlier step already did',
};

/**
 * What the agent is doing before its first card arrives. Triage's route reaches the UI about a second in,
 * well before a planner-written plan, so the wait says what kind of work is under way instead of only spinning.
 */
export function waitingText(route: TriageRoute | undefined): string {
  switch (route) {
    case undefined: return 'Reading your request…';
    case 'direct': return 'Finding the record and preparing the change…';
    case 'complex': return 'Several steps involved: planning them now…';
    case 'followup': return 'Updating your previous request…';
    case 'clarify_reply': return 'Using your answer…';
    case 'confirm_reply': return 'Running the confirmed steps…';
    case 'unsupported': return 'Checking what the platform can do…';
    case 'smalltalk': return 'Writing a reply…';
  }
}
