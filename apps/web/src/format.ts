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
const FIRST = ['name', 'title', 'number', 'subject', 'email', 'status'];
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/** One line for a preview row: what identifies the record first (name, title, number...), never ids or timestamps. */
export function rowText(row: Record<string, unknown>): string {
  const fields = Object.entries(row).filter(
    ([k, v]) =>
      (typeof v === 'string' || typeof v === 'number') && v !== '' && k !== 'id' && !/Id$/.test(k) &&
      !/At$/.test(k) && !(typeof v === 'string' && TIMESTAMP.test(v)),
  );
  const full = [row.firstName, row.lastName].filter((v) => typeof v === 'string' && v !== '').join(' ');
  const rest = fields.filter(([k]) => !(full && (k === 'firstName' || k === 'lastName')));
  const rank = (k: string): number => (FIRST.includes(k) ? FIRST.indexOf(k) : FIRST.length);
  const text = [...(full ? [full] : []), ...rest.sort(([a], [b]) => rank(a) - rank(b)).map(([, v]) => String(v))].slice(0, 4);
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

export interface TextPart { text: string; bold: boolean }
export type TextBlock =
  | { kind: 'p'; parts: TextPart[] }
  | { kind: 'ul' | 'ol'; items: TextPart[][] };

/**
 * A reply split into paragraphs and lists ("- " or "1. " lines), with **bold** runs. The model writes plain text with
 * these few marks; this turns them into structure, so nothing it writes is ever rendered as HTML.
 */
export function textBlocks(text: string): TextBlock[] {
  const blocks: TextBlock[] = [];
  let para: string[] = [];
  const flush = (): void => {
    if (para.length) blocks.push({ kind: 'p', parts: inlineParts(para.join('\n')) });
    para = [];
  };
  for (const line of text.split('\n')) {
    const bullet = /^\s*[-•]\s+(.+)$/.exec(line) ?? /^\s*\*\s+(.+)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.+)$/.exec(line);
    const item = bullet ?? numbered;
    if (item) {
      flush();
      const kind = bullet ? 'ul' : 'ol';
      const last = blocks[blocks.length - 1];
      if (last && last.kind === kind) last.items.push(inlineParts(item[1] ?? ''));
      else blocks.push({ kind, items: [inlineParts(item[1] ?? '')] });
    } else if (line.trim() === '') flush();
    else para.push(line);
  }
  flush();
  return blocks;
}

function inlineParts(s: string): TextPart[] {
  return s
    .split(/\*\*(.+?)\*\*/)
    .map((text, i) => ({ text, bold: i % 2 === 1 }))
    .filter((p) => p.text !== '');
}

/**
 * The written text of a single-record result (an email or text drafted, a note added, a review reply), shown in full
 * under its step. Records keep it in `body`, `text` or `content`, or a field ending in "Text" (`responseText`).
 */
export function recordContent(result: StepResult | undefined): { title?: string; body: string } | undefined {
  const h = result?.handle;
  if (h?.kind !== 'record' || typeof h.data !== 'object' || h.data === null) return undefined;
  const row = h.data as Record<string, unknown>;
  const key = ['body', 'text', 'content'].find((k) => k in row) ?? Object.keys(row).find((k) => k.endsWith('Text'));
  const body = key === undefined ? undefined : row[key];
  if (typeof body !== 'string' || body.trim() === '') return undefined;
  const subject = row.subject;
  return typeof subject === 'string' && subject.trim() ? { title: subject, body } : { body };
}

/** The composer grows with its text up to `max` pixels; past that it scrolls. */
export function composerHeight(contentHeight: number, max: number): { height: number; scroll: boolean } {
  return { height: Math.min(contentHeight, max), scroll: contentHeight > max };
}
