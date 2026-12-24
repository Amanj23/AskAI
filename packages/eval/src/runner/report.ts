/** Benchmark report: JSON for machines, Markdown for people, plus a stable "latest" copy. */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ScenarioRun } from './run.ts';
import { summarize, type Accuracy, type Group, type Latency, type Ratio, type Summary } from './metrics.ts';

export interface ReportMeta {
  set: string;
  system: string;
  ablation?: string;
  runs: number;
  models: { fast: string; strong: string };
  llmMode: string;
  embeddings: string;
  commit: string;
  targets: string;
  createdAt: string;
}

function git(cwd: string, args: string[]): string | undefined {
  try { return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { return undefined; }
}

export function commitOf(root: string): string {
  const head = git(root, ['rev-parse', 'HEAD']);
  if (!head) return 'unknown';
  return git(root, ['status', '--porcelain', '--untracked-files=no']) ? `${head} (dirty)` : head;
}

/** A-21: was BENCHMARK_TARGETS.md committed before the code being measured? Never creates the file. */
export function targetsStatus(root: string): string {
  const file = ['BENCHMARK_TARGETS.md', 'docs/BENCHMARK_TARGETS.md'].find((f) => existsSync(join(root, f)));
  const commit = file && git(root, ['log', '-1', '--format=%H', '--', file]);
  if (!commit) return 'targets: not committed';
  const ancestor = git(root, ['merge-base', '--is-ancestor', commit, 'HEAD']) !== undefined;
  const edited = git(root, ['status', '--porcelain', '--', file]) ? '; WARNING: the file has uncommitted edits' : '';
  return `targets: ${commit} ${ancestor ? 'is' : 'is NOT'} an ancestor of HEAD${edited}`;
}

const ms = (v: number | null): string => (v === null ? '-' : String(Math.round(v)));
const pc = (v: number): string => `${(v * 100).toFixed(1)}%`;
const usd = (v: number | undefined): string => (v === undefined ? '-' : `$${v.toFixed(5)}`);
const num = (v: number | undefined): string => (v === undefined ? '-' : v.toFixed(1));
const table = (head: string[], rows: string[][]): string =>
  [head, head.map(() => '---'), ...rows].map((r) => `| ${r.join(' | ')} |`).join('\n');

const latencyTable = (label: string, rows: Record<string, Latency>): string => table(
  [label, 'requests', 'TTFUR p50', 'TTFUR p95', 'e2e p50', 'e2e p95'],
  Object.entries(rows).map(([k, l]) => [k, String(l.n), ms(l.ttfurP50), ms(l.ttfurP95), ms(l.e2eP50), ms(l.e2eP95)]),
);

const usageRow = (label: string, g: Group, per: 'perRequest' | 'perSuccess'): string[] => {
  const u = g[per] ?? undefined;
  return [label, num(u?.llmCalls), num(u?.inputTokens), num(u?.outputTokens), num(u?.cacheReadTokens), num(u?.cacheWriteTokens), usd(u?.costUsd)];
};

const groupTable = (label: string, groups: Record<string, Group>): string => table(
  [label, 'runs', 'success', 'TTFUR p50', 'TTFUR p95', 'e2e p50', 'e2e p95', 'calls/req', 'cost/req', 'cost/success'],
  Object.entries(groups).map(([k, g]) => [k, String(g.runs), pc(g.successRate), ms(g.latency.ttfurP50), ms(g.latency.ttfurP95),
    ms(g.latency.e2eP50), ms(g.latency.e2eP95), num(g.perRequest.llmCalls), usd(g.perRequest.costUsd), usd(g.perSuccess?.costUsd)]),
);

const share = (r: Ratio): string => (r.rate === null ? '-' : `${pc(r.rate)} (${r.n}/${r.of})`);

/** Action selection and parameters next to task success (R-42). Left out when no run carries scores. */
function accuracySection(s: Summary, system: string): string[] {
  const a = s.accuracy;
  if (!a) return [];
  const row = (label: string, x: Accuracy): string[] =>
    [label, String(x.runs), share(x.taskSuccess), share(x.actionRecall), share(x.forbiddenActionRuns), share(x.paramAccuracy)];
  const systems = Object.entries(a.bySystem).map(([k, x]) => row(`system ${k === 'unlabelled' ? system : k}`, x));
  return [
    '## Action selection and parameters',
    'Action recall = required actions planned or executed over required. Forbidden-action runs = runs that used an excluded action, over runs that exclude one. Parameter accuracy = expected parameters matched over checked. Turns that ended on an accepted clarification or refusal are not applicable.',
    table(['group', 'runs', 'task success', 'action recall', 'forbidden-action runs', 'parameter accuracy'],
      [row('all', a.overall), ...systems, ...Object.entries(a.byCategory).map(([k, x]) => row(k, x))]),
  ];
}

/** Where the time and money go. Left out when no request recorded stages. */
function stageSections(s: Summary): string[] {
  if (!s.stages.length) return [];
  const purposes = Object.entries(s.byPurpose);
  return [
    '## Latency by stage',
    'Stages are LLM calls by purpose, retrieval, preview and execution. Share = time in the stage over the total end-to-end time of the same path; the rest is untraced.',
    table(['path', 'stage', 'count', 'p50 ms', 'p95 ms', 'share of e2e'],
      s.stages.map((x) => [x.path, x.stage, String(x.n), ms(x.p50), ms(x.p95), pc(x.share)])),
    ...(purposes.length ? ['### Model tokens and cost by purpose (totals)', table(['purpose', 'calls', 'input tok', 'cached input tok', 'cache write tok', 'output tok', 'cost'],
      purposes.map(([k, u]) => [k, String(u.calls), String(u.inputTokens), String(u.cacheReadTokens), String(u.cacheWriteTokens), String(u.outputTokens), usd(u.costUsd)]))] : []),
  ];
}

const cell = (t: string): string => t.replace(/\s+/g, ' ').replace(/\|/g, '\\|');

/** One row per scenario: what was asked, how each run went, and the path it took (D-49). */
function scenarioTable(runs: ScenarioRun[]): string {
  const ids = [...new Set(runs.map((r) => r.id))];
  return table(['scenario', 'category', 'request', 'result per run', 'path', 'failure type', 'calls', 'e2e ms'], ids.map((id) => {
    const rs = runs.filter((r) => r.id === id).sort((a, b) => a.run - b.run);
    const first = rs[0]!;
    const req = first.requests.filter((q) => q.kind === 'message');
    const ask = (first.request ?? []).map((m) => cell(m.length > 90 ? `${m.slice(0, 87)}…` : m)).join(' → ');
    const avg = (f: (q: (typeof req)[number]) => number): number => Math.round(rs.flatMap((r) => r.requests.filter((q) => q.kind === 'message')).reduce((n, q) => n + f(q), 0) / Math.max(1, rs.length));
    return [id, first.category, ask, rs.map((r) => (r.passed ? '✓' : '✗')).join(' '), [...new Set(req.map((q) => q.path))].join(', '), [...new Set(rs.flatMap((r) => r.failureType ?? []))].join(', ') || '-', String(avg((q) => q.llmCalls)), String(avg((q) => q.e2eMs))];
  }));
}

/** A failed run: what was asked, what the scenario checks, and each failed expectation or end-state check (D-49). */
function failureBlock(r: ScenarioRun): string {
  const where = (f: string): string => (/^assertion \d+:/.test(f) ? `end state, ${f}` : f);
  return [`### ${r.id} (run ${r.run})`, `- **Request:** ${(r.request ?? []).map(cell).join(' → ')}`, `- **Checks:** ${cell(r.checks ?? '')}`,
    ...r.failures.map((f) => `- ✗ ${cell(where(f))}`)].join('\n');
}

export function markdown(meta: ReportMeta, s: Summary, runs: ScenarioRun[]): string {
  const o = s.overall;
  const failed = runs.filter((r) => !r.passed);
  return [
    `# Eval report: ${meta.system}${meta.ablation ? ` (ablation ${meta.ablation})` : ''} on ${meta.set}`,
    [
      `- commit: ${meta.commit}`, `- ${meta.targets}`, `- models: fast ${meta.models.fast}, strong ${meta.models.strong}`,
      `- LLM_MODE: ${meta.llmMode}${meta.llmMode === 'replay' ? ' (latency = local time + recorded model time)' : ''}`,
      `- embeddings: ${meta.embeddings}`, `- runs per scenario: ${meta.runs}${meta.runs === 1 ? ' (single run)' : ''}`, `- created: ${meta.createdAt}`,
    ].join('\n'),
    '## Success',
    `${o.passed}/${o.runs} scenario runs passed (${pc(o.successRate)}); per repeat mean ${pc(s.repeats.mean)}, min ${pc(s.repeats.min)}, max ${pc(s.repeats.max)}.`,
    ...(Object.keys(s.failureTypes).length
      ? [`Failed runs by first failure type: ${Object.entries(s.failureTypes).map(([k, n]) => `${k} ${n}`).join(', ')}.`] : []),
    ...accuracySection(s, meta.system),
    '## Latency (ms, nearest-rank percentiles)',
    'By scenario label (A-02; complex = multi_step + conditional):',
    latencyTable('bucket', s.latencyByBucket),
    'By the path the system took:',
    latencyTable('path', s.latencyByPath),
    `Confirmed requests: time to plan p50 ${ms(s.confirm.timeToPlanP50)}, confirm to done p50 ${ms(s.confirm.confirmToDoneP50)} / p95 ${ms(s.confirm.confirmToDoneP95)} (A-20).`,
    ...stageSections(s),
    '## Usage and cost',
    'Per successful task = total over all runs, failed ones included, divided by passing runs (A-06).',
    table(['per', 'model calls', 'input tok', 'output tok', 'cache read', 'cache write', 'cost'],
      [usageRow('request', o, 'perRequest'), usageRow('successful task', o, 'perSuccess')]),
    '## By category',
    groupTable('category', s.byCategory),
    ...(Object.keys(s.byTag).length ? ['## By tag', groupTable('tag', s.byTag)] : []),
    '## Scenarios',
    scenarioTable(runs),
    '## Failures',
    failed.length ? failed.map(failureBlock).join('\n\n') : 'None.',
  ].join('\n\n') + '\n';
}

export function writeReport(dir: string, meta: ReportMeta, runs: ScenarioRun[]): { summary: Summary; md: string; files: string[] } {
  const summary = summarize(runs);
  const md = markdown(meta, summary, runs);
  const json = JSON.stringify({ meta, summary, runs }, null, 2) + '\n';
  const stem = [meta.set, meta.system, ...(meta.ablation ? [meta.ablation] : [])].join('-');
  const stamp = meta.createdAt.replace(/[:.]/g, '-');
  mkdirSync(dir, { recursive: true });
  const files = [stamp, 'latest'].flatMap((suffix) => ([['json', json], ['md', md]] as const).map(([ext, body]) => {
    const file = join(dir, `${stem}-${suffix}.${ext}`);
    writeFileSync(file, body);
    return file;
  }));
  return { summary, md, files };
}
