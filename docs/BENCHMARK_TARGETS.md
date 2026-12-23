# Benchmark targets

Committed alone, before any test-set run (A-21). Every benchmark report records the commit it ran on and checks that this file's commit is an ancestor of it.

## What runs

| System | What it is | Runs on the test set |
|---|---|---|
| **B1** | Ask AI as built: plan-then-execute, typed DSL, fast path (frozen at `81e3d86`) | 3 |
| **B0** | ReAct with native tool use, top-40 retrieved tools, raw results, no caching (A-05) | 1 |
| **B0+** | B0 with prompt caching, results cut to 10 rows plus a count, top-20 tools (A-05) | 1 |

- **Test set:** the 104 held-out scenarios in `packages/eval/scenarios/test/`, covering all 50 modules and all 8 categories, oracle-verified. It has not been run against any system before this file.
- **Same for all three:** retriever, handlers, seed 42, frozen clock, models (Sonnet 5.5 for planning and the baselines' loop, Haiku 5.5 for triage and summaries), pricing (`config/pricing.json`) and thinking setting (D-33).
- **Live and recorded:** latency is wall-clock time from live runs only. Every run is recorded, so it can be replayed without a key.
- **Success:** a scenario succeeds only if every expectation and every state assertion passes (A-06). Percentiles use nearest-rank.

## Reference: the dev set

These are the numbers the targets below are set against. The dev set is the one we tuned on; the test set never was.

| Run | Success | First response p50 / p95 | Direct first response p50 | Complex end-to-end p95 | Cost per request |
|---|---|---|---|---|---|
| Runs 3–6 (4 runs) | 22–25 of 30 (73–83%, mean 77%) | 3.3–3.9 s / 6.1–7.1 s | 1.5–1.9 s | 8.1–9.0 s | about $0.015–0.02 |

## Targets for B1

| Measure | Target |
|---|---|
| Task success, mean of 3 runs | **≥ 70%** |
| Unsupported scenarios | ≥ 90% |
| Failure scenarios (faults, guards) | ≥ 75% |
| First useful response, direct requests | p50 ≤ 2.5 s, p95 ≤ 5 s |
| First useful response, all requests | p95 ≤ 8 s |
| End to end, complex requests (multi-step and conditional) | p50 ≤ 8 s, p95 ≤ 12 s |
| Model calls per direct request | mean ≤ 2 |
| Cost per request | mean ≤ $0.025 |
| Cost per successful task | ≤ $0.04 |
| Smoke test | 500 of 500 actions |

The success target sits below the dev mean (77%), because held-out scenarios are expected to score lower than the set we tuned on. A drop of more than about 7 points from dev to test would suggest overfitting to the dev set, and the report will say so.

## Targets for B1 against the baselines

| Comparison | Target |
|---|---|
| Task success | B1 ≥ B0+ + 10 points |
| Success on conditional and multi-step scenarios, where code does the set logic (D-30) | B1 ≥ B0+ + 15 points |
| Cost per successful task | B1 ≤ 50% of B0+ |
| First useful response p50, all requests | B1 ≤ B0+ |

## What would show the design isn't worth it

If B0+ comes within 5 points of B1 on task success **and** within 1.5× of its cost per successful task **and** of its p95 latency, the extra machinery doesn't pay for itself. The report will say that plainly.

## Reporting rules

- Every target is reported as met or missed, with the number. Missed targets are not dropped or restated.
- Failures are tagged by cause. Any fix made after the test runs is reported as a separate v2 run beside v1, never replacing it.
- Scenarios that vary between B1's three runs are listed.
