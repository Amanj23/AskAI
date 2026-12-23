/** Scenario file schema (docs/SCENARIOS.md). Validated on load so a malformed scenario fails loudly. */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';

export const CATEGORIES = ['direct', 'indirect', 'multi_step', 'conditional', 'follow_up', 'ambiguous', 'unsupported', 'failure'] as const;
const OUTCOMES = ['plan', 'clarify', 'unsupported', 'answer'] as const;

const filterCond = z.object({ field: z.string(), op: z.enum(['eq', 'neq', 'in', 'nin', 'gt', 'gte', 'lt', 'lte', 'contains', 'exists']), value: z.unknown().optional() });
const countCmp = z.object({ eq: z.number().optional(), gte: z.number().optional(), lte: z.number().optional() });

const assertion = z.object({
  collection: z.string().optional(),
  where: z.array(filterCond).optional(),
  count: countCmp.optional(),
  ids: z.array(z.string()).optional(),
  each: z.array(filterCond).optional(),
  id: z.string().optional(),
  matches: z.record(z.string(), z.unknown()).optional(),
  outbox: z.object({ delta: countCmp }).optional(),
  unchanged: z.boolean().optional(),
  groupBy: z.string().optional(),
  maxSpread: z.number().optional(),
  /** Apply only when the turn ended with this outcome (D-19). */
  if_outcome: z.enum(OUTCOMES).optional(),
});

const oracleCall = z.object({ action: z.string(), args: z.record(z.string(), z.unknown()).default({}) });

const turn = z.object({
  user: z.string().min(1),
  expect: z.object({
    outcome: z.enum(OUTCOMES),
    outcome_alt: z.array(z.enum(OUTCOMES)).optional(),
    confirmation: z.boolean().optional(),
    confirm: z.union([z.literal('yes'), z.literal('no'), z.string()]).optional(),
    actions_include: z.array(z.string()).optional(),
    actions_include_any: z.array(z.array(z.string())).optional(),
    actions_exclude: z.array(z.string()).optional(),
    params: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
    response_mentions: z.array(z.string()).optional(),
    response_must_not: z.array(z.string()).optional(),
  }),
  oracle: z.array(oracleCall).default([]),
});

export const scenarioSchema = z.object({
  id: z.string(),
  category: z.enum(CATEGORIES),
  modules: z.array(z.string()),
  seed: z.number().int().default(42),
  now: z.string().default('2026-12-17T10:00:00+05:30'),
  faults: z.array(z.object({ action: z.string(), mode: z.enum(['timeout', 'rate_limit', 'error', 'timeout_after_commit']), times: z.number().int().min(1).default(1) })).default([]),
  notes: z.string(),
  /** Cross-category labels (e.g. safety, unseen); the report shows a row per tag. */
  tags: z.array(z.string()).optional(),
  turns: z.array(turn).min(1),
  assertions: z.array(assertion).default([]),
});

export type Scenario = z.infer<typeof scenarioSchema>;
export type Assertion = z.infer<typeof assertion>;

export function loadScenarios(dir: string): Scenario[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.yaml'))
    .sort()
    .map((f) => {
      const raw: unknown = parse(readFileSync(join(dir, f), 'utf8'));
      const res = scenarioSchema.safeParse(raw);
      if (!res.success) throw new Error(`${f}: ${res.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
      if (`${res.data.id}.yaml` !== f) throw new Error(`${f}: id ${res.data.id} does not match file name`);
      return res.data;
    });
}
