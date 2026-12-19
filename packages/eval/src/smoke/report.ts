import { mkdirSync, writeFileSync } from 'node:fs';
import type { ActionResult } from './generate.ts';

export interface ModuleRow { moduleId: string; name: string; success: number; typedError: number; fail: number }

export function summarize(results: ActionResult[], names: Record<string, string>): ModuleRow[] {
  const rows = new Map<string, ModuleRow>();
  for (const r of results) {
    const row = rows.get(r.moduleId) ?? { moduleId: r.moduleId, name: names[r.moduleId] ?? r.moduleId, success: 0, typedError: 0, fail: 0 };
    if (r.outcome === 'success') row.success += 1; else if (r.outcome === 'typed-error') row.typedError += 1; else row.fail += 1;
    rows.set(r.moduleId, row);
  }
  return [...rows.values()].sort((a, b) => a.moduleId.localeCompare(b.moduleId, 'en', { numeric: true }));
}

export function renderTable(rows: ModuleRow[]): string {
  const lines = ['module | name | success | typed-error-only | fail', '-------|------|---------|------------------|-----'];
  for (const r of rows) lines.push(`${r.moduleId} | ${r.name} | ${r.success} | ${r.typedError} | ${r.fail}`);
  const t = rows.reduce((a, r) => ({ s: a.s + r.success, e: a.e + r.typedError, f: a.f + r.fail }), { s: 0, e: 0, f: 0 });
  lines.push(`TOTAL | | ${t.s} | ${t.e} | ${t.f}`);
  return lines.join('\n');
}

export function writeReports(results: ActionResult[], names: Record<string, string>, ms: number, dir: URL): void {
  const rows = summarize(results, names);
  mkdirSync(dir, { recursive: true });
  const total = results.length;
  const ok = results.filter((r) => r.outcome === 'success').length;
  writeFileSync(new URL('smoke-report.json', dir), JSON.stringify({
    total, success: ok, successRate: total ? ok / total : 0, runtimeMs: Math.round(ms),
    overrides: results.filter((r) => r.override).length, modules: rows,
    actions: results.map((r) => ({
      id: r.id, name: r.name, risk: r.risk, outcome: r.outcome, attempts: r.attempts,
      errorCodes: [...new Set(r.errorCodes)], failure: r.failure, override: r.override,
    })),
  }, null, 2) + '\n');
  const bad = results.filter((r) => r.outcome !== 'success');
  const md = [
    '# Smoke report (R-49)', '',
    `Actions: ${total}; successful call: ${ok} (${total ? ((ok / total) * 100).toFixed(1) : '0'}%); runtime ${(ms / 1000).toFixed(1)}s.`, '',
    '## By module', '', '| module | name | success | typed-error-only | fail |', '|---|---|---|---|---|',
    ...rows.map((r) => `| ${r.moduleId} | ${r.name} | ${r.success} | ${r.typedError} | ${r.fail} |`), '',
    '## Actions without a successful call', '', '| action | name | outcome | attempts | error codes | detail |', '|---|---|---|---|---|---|',
    ...bad.map((r) => `| ${r.id} | ${r.name} | ${r.outcome} | ${r.attempts} | ${[...new Set(r.errorCodes)].join(', ')} | ${(r.failure ?? r.log.at(-1)?.detail ?? '').replace(/\|/g, '/')} |`), '',
    '## All actions', '', '| action | risk | outcome | attempts | error codes |', '|---|---|---|---|---|',
    ...results.map((r) => `| ${r.id} | ${r.risk} | ${r.outcome} | ${r.attempts} | ${[...new Set(r.errorCodes)].join(', ')} |`), '',
  ].join('\n');
  writeFileSync(new URL('smoke-report.md', dir), md);
}
