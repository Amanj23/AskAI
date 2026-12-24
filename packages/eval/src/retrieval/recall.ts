/**
 * C2.9: retrieval recall on scenario turns, without any LLM.
 * Gold for a turn = actions_include ∪ oracle actions; each actions_include_any group counts as one gold item (hit if any member is retrieved).
 * Recall@k = gold items found in the retrieved set (ranked + overlap + needs expansions) ÷ gold items.
 * Also reports "ranked-only" recall (top-k before expansions) so the value of expansions is visible.
 *
 *   tsx packages/eval/src/retrieval/recall.ts [dev|test] [--bm25] [--k=8,20]
 */
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { writeFileSync, mkdirSync } from 'node:fs';
import { createTransformersEmbedder } from '@askai/core';
import { loadScenarios } from '../scenarios/schema.ts';
import { createRegistry } from '@askai/catalog';
import { realRetriever, pct } from './common.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const set = process.argv[2] ?? 'dev';
const kArg = process.argv.find((a) => a.startsWith('--k='));
const KS = kArg ? kArg.slice(4).split(',').map(Number) : [8, 20];
const bm25Only = process.argv.includes('--bm25');
const scenarios = loadScenarios(join(HERE, '../../scenarios', set));
const retriever = await realRetriever(bm25Only ? null : createTransformersEmbedder());

interface Row { id: string; turn: number; k: number; gold: number; hit: number; rankedHit: number; missed: string[]; ms: number; candidates: number }
const rows: Row[] = [];
const reg = createRegistry();

/**
 * D-20 turn context, the same rule the agent uses (packages/core context assembly):
 *  - query for turn n>1 = previous user message + current message;
 *  - candidates also include the previous turn's plan actions and the state-changing actions of the modules it touched,
 *    so follow-ups can update/cancel what the last plan created.
 * Here the "previous plan" is the previous turn's oracle (what a correct agent executed).
 */
function contextExpansion(prevActions: string[]): Set<string> {
  const mods = new Set(prevActions.map((a) => a.split('.')[0]));
  const out = new Set(prevActions);
  for (const a of reg.actions()) if (mods.has(a.moduleId) && a.risk !== 'read') out.add(a.id);
  return out;
}

for (const s of scenarios) {
  for (const [ti, t] of s.turns.entries()) {
    const prev = ti > 0 ? s.turns[ti - 1] : undefined;
    const query = prev ? `${prev.user}\n${t.user}` : t.user;
    const ctxSet = prev ? contextExpansion([...prev.oracle.map((o) => o.action), ...(prev.expect.actions_include ?? [])]) : new Set<string>();
    const singles = new Set([...(t.expect.actions_include ?? []), ...t.oracle.map((o) => o.action)]);
    const groups = (t.expect.actions_include_any ?? []).filter((g) => !g.some((x) => singles.has(x)));
    const goldCount = singles.size + groups.length;
    if (goldCount === 0) continue; // clarify / unsupported turns have no gold actions
    for (const k of KS) {
      const t0 = performance.now();
      const res = await retriever.retrieve(query, { k });
      const ms = performance.now() - t0;
      const all = new Set([...res.map((r) => r.id as string), ...ctxSet]);
      const ranked = new Set(res.filter((r) => r.reason === 'ranked').map((r) => r.id as string));
      const missed = [...singles].filter((g) => !all.has(g));
      let hit = singles.size - missed.length;
      let rankedHit = [...singles].filter((g) => ranked.has(g)).length;
      for (const g of groups) {
        if (g.some((x) => all.has(x))) hit++; else missed.push(`any(${g.join('|')})`);
        if (g.some((x) => ranked.has(x))) rankedHit++;
      }
      rows.push({ id: s.id, turn: ti + 1, k, gold: goldCount, hit, rankedHit, missed, ms, candidates: all.size });
    }
  }
}

const summary = KS.map((k) => {
  const r = rows.filter((x) => x.k === k);
  const gold = r.reduce((a, x) => a + x.gold, 0);
  const hit = r.reduce((a, x) => a + x.hit, 0);
  const rankedHit = r.reduce((a, x) => a + x.rankedHit, 0);
  const full = r.filter((x) => x.hit === x.gold).length;
  return { k, turns: r.length, goldActions: gold, recall: hit / gold, rankedOnlyRecall: rankedHit / gold, turnsFullyCovered: full / r.length, p50ms: pct(r.map((x) => x.ms), 50), p95ms: pct(r.map((x) => x.ms), 95), meanCandidates: r.reduce((a, x) => a + x.candidates, 0) / r.length };
});

const mode = bm25Only ? 'bm25' : 'hybrid';
console.log(`Retrieval recall — ${set} set, ${mode}`);
for (const s of summary) console.log(`k=${s.k}: recall ${(s.recall * 100).toFixed(1)}% (ranked-only ${(s.rankedOnlyRecall * 100).toFixed(1)}%), turns fully covered ${(s.turnsFullyCovered * 100).toFixed(1)}% of ${s.turns}, mean candidates ${s.meanCandidates.toFixed(1)}, latency p50 ${s.p50ms.toFixed(1)}ms p95 ${s.p95ms.toFixed(1)}ms`);
for (const k of KS) {
  console.log(`\nMisses (k=${k}):`);
  for (const r of rows.filter((x) => x.k === k && x.missed.length)) console.log(`  ${r.id}#${r.turn}: ${r.missed.join(', ')}`);
}

mkdirSync(join(HERE, '../../reports'), { recursive: true });
writeFileSync(join(HERE, `../../reports/retrieval-recall-${set}-${mode}.json`), JSON.stringify({ set, mode, summary, rows }, null, 2));
