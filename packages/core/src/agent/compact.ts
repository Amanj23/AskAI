/** Compact action card for the planner (config `smallPrompt`): the facts of renderAction without the JSON Schema wrapping. */
import { z } from 'zod';
import type { ActionDef, Registry } from '../types.ts';

interface Node {
  type?: string; properties?: Record<string, Node>; required?: string[]; items?: Node; anyOf?: Node[]; oneOf?: Node[];
  additionalProperties?: Node | boolean; enum?: unknown[]; const?: unknown; description?: string; default?: unknown;
  format?: string; pattern?: string; minimum?: number; maximum?: number; exclusiveMinimum?: number;
  maxLength?: number; minItems?: number; maxItems?: number;
}

/** Explains the notation; appended to the planner's system prompt. */
export const COMPACT_NOTE = `# Reading "args" in AVAILABLE ACTIONS
Each action lists its arguments as name: type. "?" after a name means optional, "=x" is the value used when left out, a|b|c are the only allowed values, T[] is a list, {...} is an object, "..." after a type is what it means.`;

/** Longest string length worth stating: longer limits are not reached by anything a request would put there. */
const SHORT_STRING = 40;
const bounded = (n: number | undefined): n is number => n !== undefined && Math.abs(n) < Number.MAX_SAFE_INTEGER;

function range(n: Node): string {
  const lo = bounded(n.exclusiveMinimum) ? `>${n.exclusiveMinimum}` : bounded(n.minimum) ? `≥${n.minimum}` : '';
  return `${lo}${bounded(n.maximum) ? `≤${n.maximum}` : ''}`;
}

function typeOf(n: Node): string {
  if (n.const !== undefined) return JSON.stringify(n.const);
  if (n.enum) return n.enum.map((v) => String(v)).join('|');
  const union = n.anyOf ?? n.oneOf;
  if (union) return union.map(typeOf).join(' | ');
  if (n.type === 'array') {
    const item = n.items ? typeOf(n.items) : 'any';
    const size = `${n.minItems ? ` ${n.minItems}+` : ''}${bounded(n.maxItems) ? ` max ${n.maxItems}` : ''}`;
    return `${item.includes('|') && !item.startsWith('{') ? `(${item})` : item}[]${size}`;
  }
  if (n.properties) return `{${fields(n)}}`;
  if (n.type === 'object') return `{[key]: ${typeof n.additionalProperties === 'object' ? typeOf(n.additionalProperties) : 'any'}}`;
  if (n.type === 'string') {
    if (n.format) return n.format;
    const max = bounded(n.maxLength) && n.maxLength <= SHORT_STRING ? ` ≤${n.maxLength} chars` : '';
    return `string${n.pattern ? ` /${n.pattern}/` : ''}${max}`;
  }
  if (n.type === 'integer' || n.type === 'number') return `${n.type === 'integer' ? 'int' : 'number'}${range(n)}`;
  return n.type ?? 'any';
}

function fields(n: Node, notes = true): string {
  const required = new Set(n.required ?? []);
  return Object.entries(n.properties ?? {}).map(([name, p]) => {
    const fallback = p.default === undefined ? '' : ` =${JSON.stringify(p.default)}`;
    const note = notes && p.description ? ` "${p.description}"` : '';
    return `${name}${required.has(name) ? '' : '?'}: ${typeOf(p)}${fallback}${note}`;
  }).join(', ');
}

export function renderActionCompact(a: ActionDef): string {
  const schema = z.toJSONSchema(a.input, { io: 'input', unrepresentable: 'any' }) as Node;
  return `- ${a.id} ${a.name} [${a.risk}]: ${a.description}${a.useWhen ? ` (Use when: ${a.useWhen})` : ''}\n  args: ${fields(schema) || '(none)'}`;
}

/**
 * A shorter card for candidates ranked past the top ones, mostly lookups and look-alikes (D-59): no description and no
 * argument notes. "Use when" stays, since it tells look-alikes apart, and so do every argument, type and allowed value.
 */
export function renderActionBrief(a: ActionDef): string {
  const schema = z.toJSONSchema(a.input, { io: 'input', unrepresentable: 'any' }) as Node;
  return `- ${a.id} ${a.name} [${a.risk}]${a.useWhen ? ` (Use when: ${a.useWhen})` : ''}\n  args: ${fields(schema, false) || '(none)'}`;
}

/** Compact cards, and brief ones from position `fullCards` on. */
export function renderActionsCompact(registry: Registry, ids: string[], fullCards = Infinity): string {
  return ids.flatMap((id, i) => {
    const a = registry.action(id as ActionDef['id']);
    return a ? [i < fullCards ? renderActionCompact(a) : renderActionBrief(a)] : [];
  }).join('\n');
}
