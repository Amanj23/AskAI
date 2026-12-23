/**
 * Following a paged list to its end. A list action is recognised by its input schema (`limit` and `offset`), never by id.
 */
import { z } from 'zod';
import type { ActionDef, Plan, PlanStep } from '../types.ts';

/** Most rows one call gathers across pages; beyond it the list is marked truncated. */
export const MAX_PAGED_ROWS = 5000;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The largest page a paged action allows, or undefined if the action is not paged. */
function maxPage(def: ActionDef): number | undefined {
  const schema = z.toJSONSchema(def.input, { io: 'input', unrepresentable: 'any' }) as { properties?: Record<string, { maximum?: number }> };
  const { limit, offset } = schema.properties ?? {};
  return limit && offset ? limit.maximum : undefined;
}

/**
 * Does another step use the rows of `id` (forEach, an operator input, or a list in an action's args)? A count or one
 * indexed row ("$s1.count", "$s1.items[0].id") does not need them all.
 */
export function needsAllRows(plan: Plan, id: string): boolean {
  const uses = new RegExp(`(?:\\$|\\{\\{\\s*)${id}(?!\\d|\\.count\\b|(?:\\.items)?\\[\\d)`);
  const scan = (v: unknown): boolean =>
    typeof v === 'string' ? uses.test(v) : Array.isArray(v) ? v.some(scan) : isObj(v) && Object.values(v).some(scan);
  return plan.steps.some((s: PlanStep) => s.id !== id && scan({ ...s, label: '' }));
}

export interface Paged { value: unknown; truncated: boolean }

/**
 * Fetch the pages after `first` and merge their items. A `limit` in the input below the action's maximum is a request
 * for "the first N", so it is kept, and the result is marked truncated when more matched.
 */
export async function followPages(
  def: ActionDef, input: unknown, explicitLimit: boolean, first: unknown,
  call: (input: unknown) => Promise<unknown>, cap: number = MAX_PAGED_ROWS,
): Promise<Paged> {
  if (!isObj(first) || !Array.isArray(first.items) || typeof first.total !== 'number' || !isObj(input)) return { value: first, truncated: false };
  const start = typeof input.offset === 'number' ? input.offset : 0;
  const wanted = first.total - start;
  if (first.items.length >= wanted) return { value: first, truncated: false };
  const page = maxPage(def);
  if (page === undefined) return { value: first, truncated: false };
  if (explicitLimit && typeof input.limit === 'number' && input.limit < page) return { value: first, truncated: true };
  const items: unknown[] = [...first.items];
  let total = first.total;
  while (items.length < Math.min(total - start, cap)) {
    const next = await call({ ...input, limit: page, offset: start + items.length });
    if (!isObj(next) || !Array.isArray(next.items) || next.items.length === 0) break;
    items.push(...next.items);
    if (typeof next.total === 'number') total = next.total;
  }
  const kept = items.slice(0, cap);
  return { value: { ...first, items: kept, total }, truncated: kept.length < total - start };
}
