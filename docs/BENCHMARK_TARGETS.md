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

---

# v2 targets: the fixed agent on the rebuilt suite

Added in a commit of their own, after the v1 run and before any v2 test-set run. The v1 sections above are unchanged: their numbers stay the first held-out result (73.1% for the frozen agent at `81e3d86`).

## Why there is a v2
- **The agent changed because of the test set.** Fixes D-51 to D-54 came from diagnosing v1's failures, so 91 of the 105 scenarios have shaped the agent and are no longer unseen. Their v2 score is reported as "after fixing failures found on the test set".
- **The suite changed.** It went from 104 to 105 scenarios: 8 retired, 5 replaced, 9 added (D-53). The **14 scenarios tagged `unseen`** were written without looking at the agent's behaviour, and the agent has never run on them. They are the only genuinely held-out part of v2 and are reported on their own.

## What runs
| System | Commit | Scenarios | Runs |
|---|---|---|---|
| **B1 v2** | this commit (code as of `f288039`, D-54 defaults: compact planner prompt on, `lean-plan` and `read-templates` off) | all 105 | 3 |
| **B0+** | same | all 105 | 1 |
| **B0** | same | the 30-scenario subset below | 1 |

Everything else is as in v1: retriever, handlers, seed 42, frozen clock, models, pricing, thinking setting, nearest-rank percentiles, and success meaning every expectation and state assertion passes.

**B0 subset** (30 of 105, chosen per category in proportion, evenly spaced by id):
test-ambiguous-01, 04, 07 · test-conditional-01, 04, 08, 11 · test-direct-01, 06, 11, 17, 21, 24 · test-failure-01, 04, 08, 11 · test-followup-01, 05, 09 · test-indirect-01, 04, 07 · test-multistep-01, 04, 08, 12, 16 · test-unsupported-01, 04

## Targets for B1 v2
| Measure | Target |
|---|---|
| Task success, all 105, mean of 3 runs | ≥ 80% |
| Task success, the 14 `unseen` scenarios, mean of 3 runs | ≥ 65% |
| Direct requests | ≥ 90% |
| Unsupported / failure scenarios | ≥ 90% / ≥ 75% |
| First useful response, direct requests | p50 ≤ 2.5 s, p95 ≤ 5 s |
| First useful response, all requests | p95 ≤ 8 s |
| End to end, complex requests | p50 ≤ 8 s, p95 ≤ 12 s |
| Model calls per direct request | mean ≤ 2 |
| Cost per request / per successful task | ≤ $0.018 / ≤ $0.025 |

The unseen target is lower because those 14 are deliberately harder: 6 are failure and recovery cases, and 3 span 5–7 modules.

## Targets against the baselines
Unchanged from v1, measured on all 105 scenarios against B0+:
- B1 ≥ B0+ + 10 points overall, and + 15 points on conditional and multi-step scenarios;
- B1's cost per success ≤ 50% of B0+'s;
- B1's first-response p50 ≤ B0+'s.

The "not worth it" rule above also applies.

## Reporting rules
As in v1:
- every target is reported as met or missed;
- failures are tagged by type;
- scenarios that vary across the 3 runs are listed.

New in v2:
- action-selection and parameter accuracy are reported (R-42);
- traces are written for every run (R-55);
- the `unseen` and `safety` tags each get their own row.

---

# v3 targets: after the v2 diagnosis

Added in a commit of its own, after the v2 runs and the D-55/D-56 fixes, and before any v3 test-set run. v1 and v2 above are unchanged and stay reported.

## What changed since v2
- **Fixes D-55 and D-56** came from diagnosing v2's test failures, so v3 is "after fixing failures found on the test set", like v2. The 14 `unseen` scenarios were seen once, in v2. v2's 57.1% on them stays the held-out number; v3's is reported alongside and labelled as seen.
- **test-direct-22** was rewritten (impossible as written); the suite is still 105 scenarios.
- **Dev check before this commit:** 25/30 on the dev set, the same as v2's baseline variant, with no repair rounds in the stage breakdown.

## What runs
- **B1 v3:** this commit (code as of `b8e36fa`), all 105 scenarios, 3 runs.
- **B0+:** this commit, all 105, 1 run. It is rerun because D-55's search change (F4) is in the catalog both systems share.
- **B0:** not rerun; its v2 subset result is reported as v2.

Everything else is as in v2.

## Targets
The v2 targets carry over unchanged, for B1 and against B0+. They were missed in v2 and are kept, not lowered. They are restated so the report can tick them:

| Measure | Target |
|---|---|
| Task success, all 105, mean of 3 runs | ≥ 80% |
| Task success, the 14 `unseen` scenarios | ≥ 65% |
| Direct requests | ≥ 90% |
| Unsupported / failure | ≥ 90% / ≥ 75% |
| First useful response, direct | p50 ≤ 2.5 s, p95 ≤ 5 s |
| First useful response, all | p95 ≤ 8 s |
| End to end, complex | p50 ≤ 8 s, p95 ≤ 12 s |
| Model calls per direct request | ≤ 2 |
| Cost per request / per success | ≤ $0.018 / ≤ $0.025 |

**Against B0+** (all 105):
- ≥ +10 points overall;
- ≥ +15 points on conditional and multi-step;
- cost per success ≤ 50% of B0+'s;
- first-response p50 ≤ B0+'s.

**v3-specific expectation, stated before the run:** multi-step improves on v2's 68.4%, and fewer than 10 repair rounds across the 3 runs (v2 had 42).

---

# v4 targets: long requests and the fast path

Added in a commit of its own, after the v3 report and before any v4 test-set run. v1–v3 above are unchanged and stay reported.

## What changed since v3
- **Fixes D-59 came from the dev set and from live UI testing, not from the test set.** That covers retrieval (every write gets its lookups, parts embedded alone), the planner (search before saying no; replies keep the question's candidates), the fast path (expect-one field refs), brief cards past the top 15, stages by name, workload order, the singular-reference and named-record rules, and the module directory for capability questions.
- **The dev set gained one scenario** (dev-complex-02, 12 modules); the test set (v2, D-58) is unchanged.
- **Dev check before this commit:** 28 of 31 on the full run. The two failures found since were fixed (the workload order) or rerun as variance (cancel-01, 3 of 3).

## What runs
- **B1 v4:** this commit, all 105, 3 runs.
- **B0+:** this commit, all 105, 1 run. It's rerun because the shared catalog changed (stages by name, workload order, tag synonyms).
- **B0:** not rerun.

## Targets
The v3 targets carry over unchanged, for B1 and against B0+ (see the v3 section). **v4-specific expectations, stated before the run:**
- conditional + multi-step at least v3's 89.9%, within run-to-run noise;
- fewer direct requests falling back to the planner than v3's 55 of 146;
- direct first-response p95 below v3's 6.5 s;
- planner p50 no more than 0.3 s above v3's 3.2 s;
- fewer than 10 repair rounds (v3: 13).
