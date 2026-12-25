/** Aggregation of scenario runs into success, latency and cost figures (A-02, A-06, A-17, D-30). */
import { addScores, emptyScore } from './expect.ts';
import type { RequestRecord, ScenarioRun, Usage } from './run.ts';

/** Nearest-rank percentile; null on an empty sample. */
export function percentile(xs: number[], p: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.max(0, Math.ceil((p / 100) * s.length) - 1)]!;
}

export interface Latency { n: number; ttfurP50: number | null; ttfurP95: number | null; e2eP50: number | null; e2eP95: number | null }

export interface Group {
  runs: number;
  passed: number;
  successRate: number;
  requests: number;
  latency: Latency;
  perRequest: Usage;
  /** All cost, failed runs included, over passing runs (A-06); null when nothing passed. */
  perSuccess: Usage | null;
}

/** One stage on one path ('all' = every request). */
export interface StageStat {
  path: string;
  stage: string;
  n: number;
  p50: number | null;
  p95: number | null;
  /** Time in this stage over the total end-to-end time of the path's requests. */
  share: number;
}

export interface PurposeUsage extends Omit<Usage, 'llmCalls'> { calls: number }

/** A count over what it was checked against; rate is null when nothing was checked. */
export interface Ratio { n: number; of: number; rate: number | null }

export interface Accuracy {
  runs: number;
  taskSuccess: Ratio;
  /** Required actions planned or executed over required actions. */
  actionRecall: Ratio;
  /** Runs that used an excluded action over runs with an excluded list. */
  forbiddenActionRuns: Ratio;
  /** Expected params matched over expected params checked. */
  paramAccuracy: Ratio;
}

export interface Summary {
  /** R-42; absent when no run carries scores. */
  accuracy?: { overall: Accuracy; byCategory: Record<string, Accuracy>; bySystem: Record<string, Accuracy> };
  stages: StageStat[];
  /** Model calls, tokens and cost totalled by the purpose of the call. */
  byPurpose: Record<string, PurposeUsage>;
  overall: Group;
  /** Success rate of each repeat, and their mean/min/max (A-17). */
  repeats: { rates: number[]; mean: number; min: number; max: number };
  /** A-02: direct; complex = multi_step + conditional; the other categories on their own rows. */
  latencyByBucket: Record<string, Latency>;
  latencyByPath: Record<string, Latency>;
  byCategory: Record<string, Group>;
  /** A run counts once under each of its tags. */
  byTag: Record<string, Group>;
  /** Failed scenario runs by the type of their first failure. */
  failureTypes: Record<string, number>;
  confirm: { timeToPlanP50: number | null; confirmToDoneP50: number | null; confirmToDoneP95: number | null };
}

export const bucketOf = (category: string): string => (category === 'multi_step' || category === 'conditional' ? 'complex' : category);

function latency(rs: RequestRecord[]): Latency {
  const ttfur = rs.flatMap((r) => (r.ttfurMs === null ? [] : [r.ttfurMs]));
  const e2e = rs.map((r) => r.e2eMs);
  return { n: rs.length, ttfurP50: percentile(ttfur, 50), ttfurP95: percentile(ttfur, 95), e2eP50: percentile(e2e, 50), e2eP95: percentile(e2e, 95) };
}

const FIELDS = ['llmCalls', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'costUsd'] as const;
const usageOver = (rs: RequestRecord[], n: number): Usage =>
  Object.fromEntries(FIELDS.map((f) => [f, rs.reduce((sum, r) => sum + r[f], 0) / Math.max(1, n)])) as unknown as Usage;

function group(runs: ScenarioRun[]): Group {
  const requests = runs.flatMap((r) => r.requests);
  const passed = runs.filter((r) => r.passed).length;
  return {
    runs: runs.length,
    passed,
    successRate: runs.length ? passed / runs.length : 0,
    requests: requests.length,
    latency: latency(requests),
    perRequest: usageOver(requests, requests.length),
    perSuccess: passed ? usageOver(requests, passed) : null,
  };
}

function groupBy<T>(xs: T[], key: (x: T) => string): Record<string, T[]> {
  const out: Record<string, T[]> = {};
  for (const x of xs) (out[key(x)] ??= []).push(x);
  return out;
}

const mapValues = <T, R>(o: Record<string, T>, f: (v: T) => R): Record<string, R> =>
  Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, f(v)]));

function stageStats(path: string, rs: RequestRecord[]): StageStat[] {
  const e2e = rs.reduce((n, r) => n + r.e2eMs, 0);
  const samples = groupBy(rs.flatMap((r) => r.stages ?? []), (s) => s.stage);
  return Object.entries(mapValues(samples, (g) => g.map((s) => s.ms))).map(([stage, ms]) => (
    { path, stage, n: ms.length, p50: percentile(ms, 50), p95: percentile(ms, 95), share: e2e ? ms.reduce((a, b) => a + b, 0) / e2e : 0 }
  ));
}

function purposeUsage(rs: RequestRecord[]): Record<string, PurposeUsage> {
  const priced = rs.flatMap((r) => r.stages ?? []).flatMap((s) => (s.usage ? [{ stage: s.stage, usage: s.usage }] : []));
  return mapValues(groupBy(priced, (s) => s.stage), (g) => g.reduce<PurposeUsage>((t, { usage }) => ({
    calls: t.calls + 1,
    inputTokens: t.inputTokens + usage.inputTokens,
    outputTokens: t.outputTokens + usage.outputTokens,
    cacheReadTokens: t.cacheReadTokens + usage.cacheReadTokens,
    cacheWriteTokens: t.cacheWriteTokens + usage.cacheWriteTokens,
    costUsd: t.costUsd + usage.costUsd,
  }), { calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 }));
}

const ratio = (n: number, of: number): Ratio => ({ n, of, rate: of ? n / of : null });

function accuracy(runs: ScenarioRun[]): Accuracy {
  const t = runs.reduce((sum, r) => (r.scores ? addScores(sum, r.scores) : sum), emptyScore());
  const excluded = runs.filter((r) => r.scores?.forbiddenChecked);
  return {
    runs: runs.length,
    taskSuccess: ratio(runs.filter((r) => r.passed).length, runs.length),
    actionRecall: ratio(t.hit, t.required),
    forbiddenActionRuns: ratio(excluded.filter((r) => r.scores!.forbidden).length, excluded.length),
    paramAccuracy: ratio(t.paramsMatched, t.paramsChecked),
  };
}

/** Turns scenario runs into the report's numbers: success, latency percentiles, tokens and cost, by category and path. */
export function summarize(runs: ScenarioRun[]): Summary {
  const rates = Object.values(groupBy(runs, (r) => String(r.run))).map((g) => g.filter((r) => r.passed).length / g.length);
  const tagged = runs.flatMap((r) => r.requests.map((q) => ({ q, bucket: bucketOf(r.category) })));
  const requests = tagged.map((t) => t.q);
  const planMs = requests.flatMap((r) => (r.confirmMs !== null && r.timeToPlanMs !== null ? [r.timeToPlanMs] : []));
  const confirmMs = requests.flatMap((r) => (r.confirmMs === null ? [] : [r.confirmMs]));
  return {
    ...(runs.some((r) => r.scores) ? { accuracy: {
      overall: accuracy(runs),
      byCategory: mapValues(groupBy(runs, (r) => r.category), accuracy),
      bySystem: mapValues(groupBy(runs, (r) => r.system ?? 'unlabelled'), accuracy),
    } } : {}),
    overall: group(runs),
    stages: [...stageStats('all', requests), ...Object.entries(groupBy(requests, (r) => r.path)).sort(([a], [b]) => a.localeCompare(b)).flatMap(([p, rs]) => stageStats(p, rs))],
    byPurpose: purposeUsage(requests),
    repeats: {
      rates,
      mean: rates.length ? rates.reduce((a, b) => a + b, 0) / rates.length : 0,
      min: rates.length ? Math.min(...rates) : 0,
      max: rates.length ? Math.max(...rates) : 0,
    },
    latencyByBucket: mapValues(groupBy(tagged, (t) => t.bucket), (g) => latency(g.map((t) => t.q))),
    latencyByPath: mapValues(groupBy(requests, (r) => r.path), latency),
    byCategory: mapValues(groupBy(runs, (r) => r.category), group),
    byTag: mapValues(groupBy(runs.flatMap((r) => (r.tags ?? []).map((tag) => ({ tag, r }))), (t) => t.tag), (g) => group(g.map((t) => t.r))),
    failureTypes: mapValues(groupBy(runs.filter((r) => !r.passed), (r) => r.failureType ?? 'unlabelled'), (g) => g.length),
    confirm: { timeToPlanP50: percentile(planMs, 50), confirmToDoneP50: percentile(confirmMs, 50), confirmToDoneP95: percentile(confirmMs, 95) },
  };
}
