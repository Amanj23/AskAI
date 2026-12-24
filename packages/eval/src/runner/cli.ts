/**
 * `pnpm eval [dev|test] [--system b1|b0|b0plus] [--runs N] [--ids a,b] [--ablation <name>] [--embeddings local|none] [--cassettes <dir>] [--traces <dir>]`
 * LLM_MODE = live (default) | record | replay. Ablations apply to b1 only; baselines use the strong model.
 */
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createCatalogRetriever, defaultModels } from '@askai/server/runtime';
import { toolModelFromEnv } from '../baseline/model.ts';
import { createReactSystem, watchedModel, VARIANTS, type Variant } from '../baseline/react.ts';
import { loadScenarios, type Scenario } from '../scenarios/schema.ts';
import { ABLATIONS, llmFor, runCassetteDir } from './ablations.ts';
import { commitOf, targetsStatus, writeReport } from './report.ts';
import { runScenario, type RunnerOptions, type ScenarioRun } from './run.ts';

const PKG = join(dirname(fileURLToPath(import.meta.url)), '../..');
const ROOT = join(PKG, '../..');
const USAGE = `usage: pnpm eval [dev|test] [--system b1|b0|b0plus] [--runs N] [--ids a,b] [--ablation ${Object.keys(ABLATIONS).join('|')}] [--embeddings local|none] [--cassettes <dir>] [--traces <dir>]`;

async function main(): Promise<void> {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      system: { type: 'string', default: 'b1' }, runs: { type: 'string', default: '1' }, ids: { type: 'string' },
      ablation: { type: 'string' }, embeddings: { type: 'string', default: 'local' }, cassettes: { type: 'string' }, traces: { type: 'string' },
    },
  });
  const set = positionals[0] ?? 'dev';
  const system = v.system;
  const runs = Number(v.runs);
  const ablation = v.ablation === undefined ? undefined : ABLATIONS[v.ablation];
  const embeddings = v.embeddings;
  if (!['dev', 'test'].includes(set) || (system !== 'b1' && !(system in VARIANTS)) || (system !== 'b1' && v.ablation !== undefined) || !Number.isInteger(runs) || runs < 1
    || (v.ablation !== undefined && !ablation) || (embeddings !== 'local' && embeddings !== 'none')) throw new Error(USAGE);

  const only = v.ids?.split(',');
  const scenarios = loadScenarios(join(PKG, 'scenarios', set)).filter((s) => !only || only.includes(s.id));
  const unknown = only?.filter((id) => !scenarios.some((s) => s.id === id));
  if (unknown?.length || !scenarios.length) throw new Error(`no such scenario in ${set}: ${unknown?.join(', ') || '(set is empty)'}`);

  const retriever = await createCatalogRetriever(embeddings);
  await retriever.retrieve('warm up'); // A-14: benchmarks run warm
  const llm = llmFor(ablation);
  const models = ablation?.models?.(defaultModels()) ?? defaultModels();
  // --cassettes <dir>: recordings kept per scenario-run (D-50), so a replay reproduces each run exactly
  const perRun = v.cassettes === undefined ? undefined : resolve(v.cassettes);
  const dirFor = (kind: 'llm' | 'tools', s: Scenario, run: number): string => runCassetteDir(perRun!, set, system, v.ablation, kind, s.id, run);
  // --traces <dir>: one JSONL per scenario-run, in a folder per set and system so comparisons don't overwrite each other
  const traceDir = v.traces === undefined ? undefined : resolve(v.traces, [set, system, ...(v.ablation ? [v.ablation] : [])].join('-'));
  const options: RunnerOptions = {
    retriever, models, ...(ablation?.config ? { config: ablation.config } : {}),
    ...(traceDir ? { traceDir } : {}),
    llm: perRun ? (s, run) => llmFor(ablation, dirFor('llm', s, run)) : () => llm,
  };
  if (system !== 'b1') {
    const tools = perRun ? undefined : toolModelFromEnv();
    options.system = (rt, { watch, scenario, run }) => createReactSystem(rt, {
      model: watchedModel(tools ?? toolModelFromEnv(dirFor('tools', scenario, run)), watch), modelId: models.strong, variant: system as Variant,
    });
  }

  const results: ScenarioRun[] = [];
  for (let run = 1; run <= runs; run++) {
    for (const s of scenarios) {
      const r = await runScenario(s, run, options);
      results.push({ ...r, system });
      console.log(`${r.passed ? 'PASS' : 'FAIL'} ${r.id} (run ${run})${r.passed ? '' : `: ${r.failures[0]}`}`);
    }
  }

  const report = writeReport(join(PKG, 'reports'), {
    set, system, ...(v.ablation ? { ablation: v.ablation } : {}), runs, models, llmMode: process.env.LLM_MODE ?? 'live', embeddings,
    commit: commitOf(ROOT), targets: targetsStatus(ROOT), createdAt: new Date().toISOString(),
  }, results);
  console.log(`\n${report.md.split('## Failures')[0]}`);
  console.log(`reports: ${report.files.join('\n         ')}`);
  if (traceDir) console.log(`traces:  ${traceDir}`);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
});
