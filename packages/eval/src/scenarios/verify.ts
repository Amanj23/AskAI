/**
 * `pnpm eval:verify [dev|test] [ids...]`: proves every scenario's expected answer against real data, with no LLM (docs/SCENARIOS.md).
 *  1. Oracle run: apply each turn's oracle calls through the real handlers; every assertion must pass.
 *  2. Null run: do nothing; state-changing scenarios must FAIL at least one assertion.
 *  3. Schema checks: action ids exist, params keys exist in the action input, no $refs/@dates in oracle args,
 *     and "modules" lists the module of every oracle action (module coverage is counted from that list).
 *  4. Discoverability: every record id in an oracle step can be found through a read action (or the user typed it).
 */
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import type { ActionId, HandlerContext } from '@askai/core';
import { createRegistry } from '@askai/catalog';
import { createSeededStore, type Store } from '@askai/store';
import { loadScenarios, type Scenario } from './schema.ts';
import { checkAssertions } from './assertions.ts';
import { discoverabilityProblems } from './discoverability.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../scenarios');
const reg = createRegistry();

function fresh(s: Scenario): { store: Store; ctx: HandlerContext<Store> } {
  const store = createSeededStore({ seed: s.seed, now: s.now });
  return { store, ctx: { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } } };
}

function schemaProblems(s: Scenario): string[] {
  const p: string[] = [];
  if (s.category !== 'unsupported' && s.modules.length === 0) p.push('modules empty');
  for (const m of s.modules) if (!reg.modules().some((x) => x.id === m)) p.push(`unknown module ${m}`);
  for (const t of s.turns) {
    const e = t.expect;
    const ids = [...(e.actions_include ?? []), ...(e.actions_exclude ?? []), ...(e.actions_include_any ?? []).flat(), ...Object.keys(e.params ?? {})];
    for (const id of ids) if (!reg.action(id as ActionId)) p.push(`unknown action ${id}`);
    for (const [id, params] of Object.entries(e.params ?? {})) {
      const a = reg.action(id as ActionId);
      if (!a) continue;
      const js = z.toJSONSchema(a.input, { unrepresentable: 'any', io: 'input' }) as { properties?: Record<string, unknown> };
      for (const k of Object.keys(params)) if (!(k in (js.properties ?? {}))) p.push(`param ${id}.${k} not in input`);
    }
    for (const o of t.oracle) {
      if (!reg.action(o.action as ActionId)) p.push(`oracle unknown action ${o.action}`);
      const m = o.action.split('.')[0]!;
      if (!(s.modules as string[]).includes(m)) p.push(`oracle action ${o.action} is in ${m}, which "modules" does not list`);
      if (/"[@$][a-zA-Z]/.test(JSON.stringify(o.args))) p.push(`oracle args contain $ref/@date: ${o.action}`);
    }
  }
  for (const f of s.faults) if (!reg.action(f.action as ActionId)) p.push(`fault on unknown action ${f.action}`);
  return p;
}

/** Proves a scenario with no model: its expected actions must pass every assertion and doing nothing must fail one. */
export async function verifyScenario(s: Scenario): Promise<{ ok: boolean; lines: string[] }> {
  const lines: string[] = [];
  const problems = schemaProblems(s);
  const stateChanging = !s.assertions.some((a) => a.unchanged);

  const o = fresh(s);
  const base = { hash: o.store.hash(), outbox: o.store.outbox.count() };
  const oracleErrors: string[] = [];
  for (const t of s.turns) for (const call of t.oracle) {
    const a = reg.action(call.action as ActionId);
    if (!a) continue;
    try { await a.handler(a.input.parse(call.args), o.ctx); }
    catch (e) { oracleErrors.push(`${call.action} → ${(e as { code?: string }).code ?? ''} ${(e as Error).message.slice(0, 140)}`); }
  }
  const oracle = checkAssertions(s.assertions, o.store, base);
  // After the assertions: discovery probes must not be able to influence them.
  problems.push(...await discoverabilityProblems(s, reg, o.ctx, fresh(s).store));
  const n = fresh(s);
  const nul = checkAssertions(s.assertions, n.store, { hash: n.store.hash(), outbox: n.store.outbox.count() });

  const oracleOk = oracleErrors.length === 0 && oracle.every((r) => r.ok);
  const nullOk = stateChanging ? nul.some((r) => !r.ok) : nul.every((r) => r.ok);
  const ok = oracleOk && nullOk && problems.length === 0 && s.assertions.length > 0;
  lines.push(`${ok ? 'PASS' : 'FAIL'} ${s.id.padEnd(24)} ${s.category.padEnd(12)} oracle:${oracleOk ? 'ok' : 'BAD'} null:${stateChanging ? (nullOk ? 'fails-as-expected' : 'DID-NOT-FAIL') : nullOk ? 'unchanged-ok' : 'BAD'} assertions:${s.assertions.length}`);
  if (!ok) {
    if (s.assertions.length === 0) lines.push('   no assertions');
    for (const p of problems) lines.push(`   problem: ${p}`);
    for (const e of oracleErrors) lines.push(`   oracle error: ${e}`);
    for (const r of oracle.filter((x) => !x.ok)) lines.push(`   oracle assertion failed: ${r.detail}`);
    if (!nullOk) for (const r of nul) lines.push(`   null run: ${r.ok ? 'pass' : 'fail'} ${r.detail}`);
  }
  return { ok, lines };
}

export function coverage(scenarios: Scenario[]): { modulesCovered: number; missing: string[]; byCategory: Record<string, number> } {
  const all = reg.modules().map((m) => m.id);
  const seen = new Set(scenarios.flatMap((s) => s.modules));
  const byCategory: Record<string, number> = {};
  for (const s of scenarios) byCategory[s.category] = (byCategory[s.category] ?? 0) + 1;
  return { modulesCovered: all.filter((m) => seen.has(m)).length, missing: all.filter((m) => !seen.has(m)), byCategory };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const set = process.argv[2] ?? 'dev';
  const only = process.argv.slice(3);
  const scenarios = loadScenarios(join(ROOT, set)).filter((s) => only.length === 0 || only.includes(s.id));
  let failed = 0;
  for (const s of scenarios) {
    const r = await verifyScenario(s);
    if (!r.ok) failed++;
    console.log(r.lines.join('\n'));
  }
  const cov = coverage(scenarios);
  console.log(`\n${scenarios.length - failed}/${scenarios.length} verified · modules covered ${cov.modulesCovered}/50 · by category ${JSON.stringify(cov.byCategory)}`);
  if (cov.missing.length) console.log(`modules not covered: ${cov.missing.join(' ')}`);
  process.exitCode = failed ? 1 : 0;
}
