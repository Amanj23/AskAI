# Retrieval recall: dev set (C2.9, 19 Dec)

27 scenario turns that have gold actions (the clarify, unsupported and answer-only turns are excluded). There is no LLM in the loop.
- **Recall:** the gold actions found among the planner's candidates (ranked top-k, plus overlap and needs expansions, plus D-20 turn context), divided by all gold actions.
- **Ranked-only:** the same, counting only the top-k before any expansions.

| Mode | k | Recall | Ranked-only | Turns fully covered | Latency p50 / p95 |
|---|---|---|---|---|---|
| Hybrid (BM25 + bge-small) | 8 | 89.4% | 70.2% | 85.2% | 14.1 / 24.8 ms |
| Hybrid | **20** | **95.7%** | 76.6% | 92.6% | 12.4 / 20.9 ms |
| BM25 only | 8 | 80.9% | 63.8% | 74.1% | 4.5 / 12.6 ms |
| BM25 only | 20 | 93.6% | 78.7% | 92.6% | 3.6 / 8.8 ms |

Before the D-20 turn context, hybrid recall@20 was 89.4%.

**Remaining misses (hybrid, k=20):**
- `dev-ambiguous-03`: heavy typos. The fix is triage's `searchQuery` (D-21), which needs the API key.
- `dev-indirect-01`: `M17.A01` Create event trigger is outside the needs cap. To be handled by D-21 and the `need_actions` escape hatch.

**Caveat:** this is the dev set, and D-20 and D-22 were tuned while looking at it. The held-out test set (Day 4) is the honest number.

Reproduce with `npx tsx packages/eval/src/retrieval/recall.ts dev [--bm25]`. Raw rows are in `retrieval-recall-dev-{hybrid,bm25}.json`.
