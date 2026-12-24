# Benchmark report

Ask AI (B1) against two baselines on the held-out test set. The targets are in `BENCHMARK_TARGETS.md`, committed before each run. The full machine-generated reports, redacted logs and recordings for every run are in `.askai-runs/` (git-ignored; see "Reproducing" below).

## Headline (final run, v3)

| | Ask AI (B1) | B0+ | B0 |
|---|---|---|---|
| Task success | **87.9%** (277/315) | 76.2% (80/105) | 80.0% (24/30, subset) |
| Unseen scenarios (14) | **76.2%** (32/42) | 50.0% (7/14) | — |
| Conditional + multi-step | **89.9%** (89/99) | 84.8% (28/33) | 55.6% (5/9, subset) |
| First useful response p50 / p95 | **4.4 s** / **9.1 s** | 5.1 s / 12.2 s | 5.1 s / 17.1 s (subset) |
| Cost per successful task | **$0.0246** | $0.0749 | $0.208 (subset) |
| Model calls per request | 2.4 | 3.2 | 3.1 |

- **Runs:** B1 ran every scenario 3 times (315 runs), on commit `8805448`. B0+ ran once per scenario (105 runs), on the same commit. B0 ran once on a fixed 30-scenario subset in v2 (commit `3c4ce99`); it isn't rerun because it costs about $5 for 30 scenarios.
- **The run-to-run spread for B1:** 84.8%–89.5% across its three repeats.
- **Cost per successful task** = the cost of every run, failed ones included, divided by the runs that passed (A-06). B1: $6.81 ÷ 277. B0+: $5.99 ÷ 80.
- **"Not worth it" check (from the targets):** B0+ isn't within 5 points of B1 on success (11.7 behind), so the extra machinery pays for itself on this suite.

## Targets: met or missed

Targets as committed for v3 (`ee848fb`, an ancestor of the run's commit). Nothing was lowered after a run.

| Measure | Target | Result | |
|---|---|---|---|
| Task success, all 105 | ≥ 80% | 87.9% | ✅ |
| Unseen scenarios | ≥ 65% | 76.2% (seen once before; see the notes) | ✅ |
| Direct requests | ≥ 90% | 85.7% | ❌ |
| Unsupported / failure scenarios | ≥ 90% / ≥ 75% | 100% / 88.1% | ✅ |
| First useful response, direct | p50 ≤ 2.5 s, p95 ≤ 5 s | 2.1 s / 6.5 s | ✅ / ❌ |
| First useful response, all requests | p95 ≤ 8 s | 9.1 s | ❌ |
| End to end, complex requests | p50 ≤ 8 s, p95 ≤ 12 s | 6.5 s / 13.9 s | ✅ / ❌ |
| Model calls per direct request | ≤ 2 | 1.8 | ✅ |
| Cost per request / per success | ≤ $0.018 / ≤ $0.025 | $0.0173 / $0.0246 | ✅ |
| Against B0+: overall | ≥ +10 points | +11.7 | ✅ |
| Against B0+: conditional + multi-step | ≥ +15 points | +5.1 | ❌ |
| Against B0+: cost per success | ≤ 50% | 33% | ✅ |
| Against B0+: first response p50 | ≤ B0+ | 4.4 s vs 5.1 s | ✅ |
| v3 expectation: multi-step above v2 | > 68.4% | 93.0% | ✅ |
| v3 expectation: repair rounds | < 10 | 13 | ❌ |

**Missed:** direct success, three latency tails (direct p95, all-requests p95, complex p95), the conditional + multi-step margin over B0+, and the repair count.

- **Against B0+ on conditional + multi-step**, B1 is 5.1 points ahead, not 15. B0+ is a tool-calling loop that sees each action in full and reacts to every result, which suits these scenarios. It does so at 3× the cost per success, and with slower first responses.
- **Against B0** on the 30 scenarios it ran, B1 is 29.6 points ahead on conditional + multi-step (85.2% vs 55.6%). Those are only 9 scenarios, run once, and B0 ran on the v2 checks, which were slightly looser for the scenarios that send messages. Treat it as indicative, not as a measured target.

## By category

| Category | Scenarios | B1 final | B1 v2 | B0+ |
|---|---|---|---|---|
| Ambiguous | 9 | 88.9% | 88.9% | 66.7% |
| Conditional | 14 | 85.7% | 92.9% | 92.9% |
| Direct | 21 | 85.7% | 82.5% | 81.0% |
| Failure | 14 | 88.1% | 85.7% | 85.7% |
| Follow-up | 12 | 83.3% | 86.1% | 50.0% |
| Indirect | 10 | 83.3% | 63.3% | 50.0% |
| Multi-step | 19 | 93.0% | 68.4% | 78.9% |
| Unsupported | 6 | 100% | 100% | 100% |

- **Biggest gains over v2:** multi-step (+24.6) and indirect (+20). These came from showing the planner more candidate actions on multi-part requests (D-56), and from the rules for choosing people and for standing routines (D-57).
- **Conditional fell 7 points.** Three scenarios explain it:
  - conditional-12 (0/3) planned without the tag action;
  - conditional-13 (1/3) said it couldn't find the booking page by name;
  - conditional-04 (2/3) set the wrong due dates once.

  None was targeted by a change. They look like the side cost of the larger candidate list, but that isn't proven.
- **B1 leads B0+ most** where conversation state and judgement matter: follow-up (+33 points), indirect (+33) and ambiguous (+22).

## Action selection and parameters

| | Action recall | Forbidden action used | Parameter accuracy |
|---|---|---|---|
| B1 | 92.7% (442/477) | 1.7% of runs (3/177) | 89.9% (124/138) |
| B0+ | 83.6% (133/159) | 3.4% (2/59) | 76.1% (35/46) |

Recall counts required actions planned or executed. Parameter accuracy counts expected arguments matched.

## Latency

| Path | Requests | First response p50 / p95 | End to end p50 / p95 |
|---|---|---|---|
| Fast path (triage plans it) | 108 | 1.4 s / 1.9 s | 1.6 s / 2.7 s |
| Planner | 285 | 5.1 s / 10.2 s | 6.1 s / 11.7 s |

**Where the time goes** (share of end-to-end time, all requests):
- the planner call, 52%;
- triage, 29%;
- the read summary, 13%;
- retrieval, preview and execution together, under 2%.

**Why it rose since v2** (all-requests p95 8.3 s → 9.1 s):
- **The planner call got slower:** p50 2.6 s → 3.2 s, p95 5.2 s → 6.4 s. Its prompt grew from about 8.5k to 11k tokens at the median, because multi-part requests now get 25 candidate actions instead of 15 (D-56). Output length didn't change (about 315 tokens).
- **That change is what lifted multi-step** from 68.4% to 93.0%. The tail latency was traded for accuracy.
- **Fewer repair rounds** (42 → 13) saved about 70 s of total time; the larger prompts cost about 220 s.
- **Some of the gap may be the API itself:** time per output token rose from about 8 to 10 ms, more than the prompt growth explains. v2 and the final run ran at different times of day, so this can't be separated out.

**Not done, and why:**
- Shorter cards for the 10 extra candidates would likely recover about 0.5 s on planner calls. It wasn't tried, because any change means another full test run.
- Triage is the next-largest share. Removing it means redesigning the fast path.

## Failures (final run)

38 failed runs. By first failure type: wrong behaviour 20 (mostly an unneeded clarify, or a plan instead of a question), missing action 11, wrong final state 7.

**Never passed (8 scenarios, 24 runs).** Five of the eight also fail for B0+, marked †.

| Scenario | What happened |
|---|---|
| ambiguous-08 † | Changed the monthly price without asking which of two prices was meant |
| conditional-12 | Planned without the tag action |
| direct-06 | Lookup used `nameContains: "high score leads"`, which misses "High-Score Leads": the `contains` filters don't ignore punctuation. A catalog fix, not made |
| direct-23 † | Couldn't find the "downtown office" listing |
| failure-02 | Added a `status: published` filter nobody asked for, so it couldn't find the draft course and say it was unpublished |
| followup-12 † | Asked about a "campaign note" field instead of doing the part it could |
| indirect-08 † | "That offer is still up" → didn't connect it to unpublishing the landing page (wording gap, D-56) |
| multistep-04 † | Planned without one required action |

**Varied across the 3 runs (12 scenarios):** conditional-04, conditional-13, direct-02, direct-03, direct-24, failure-06, followup-03, followup-05, followup-08, indirect-01, indirect-06, multistep-18.

## History

| Run | Commit | Suite | Success | Multi-step | First response p50 / p95 | Cost per success |
|---|---|---|---|---|---|---|
| v1 (frozen agent) | `42f6725` | 104 | 73.1% | 73.7% | 3.7 s / 8.4 s | $0.0329 |
| v2 | `3c4ce99` | 105 | 81.9% | 68.4% | 3.9 s / 8.3 s | $0.0222 |
| v3, final | `8805448` | 105 | **87.9%** | **93.0%** | 4.4 s / 9.1 s | $0.0246 |

- **v1 met its own targets** on success (≥ 70%) and cost ($0.020 per request, $0.033 per success). It missed two latency tails: direct p95 5.5 s (target 5 s) and all-requests p95 8.4 s (target 8 s).
- **On the 96 scenarios common to all three runs:** 70.8% → 83.0% → 87.8%.
- **The suite changed between v1 and v2** (8 retired, 5 replaced, 9 added; D-53). Compare categories across those two on the common 96 only.
- **Between v2 and final:** 19 scenarios improved and 12 regressed. Most regressions were 3/3 → 2/3, within run-to-run variation; the clear ones are listed under Failures.

## How far to trust these numbers

- **The test set shaped the agent.** Fixes after v1 (D-51–D-54) and after v2 (D-55, D-56) came from diagnosing test-set failures. The fixes are general (no scenario wording in code; CLAUDE.md rule 1), but 91 of the 105 scenarios are no longer unseen by us. Read 87.9% as "after fixing failures found on this test set".
- **The unseen subset is the cleaner signal.** The 14 `unseen` scenarios were run once before, in v2, at 57.1%, and that stays the held-out number. The final 76.2% is labelled as seen, though none of the changes since were aimed at them.
- **The last changes came from the dev set only.** D-57 was tuned on the dev set, which went from 25 to 28 of 30. The v3 run was started at `b8e36fa` and stopped by an empty API balance after 24 of 105 scenarios (68 of 72 runs passed). Those runs were discarded, D-57 went in, and v3 was rerun from the start at `8805448`.
- **The test set itself changed once more, stricter.** Ten scenarios that send messages now also check the recipient, not just the count (test set v2, D-58). No check was loosened.
- **Baselines ran once each.** B0+'s figures carry more noise than B1's three-run means: one scenario is about 1 point overall, and about 3 points on conditional + multi-step.
- **Fixed conditions:** the same retriever, handlers, seed 42, frozen clock (2026-12-17 10:00 IST), models (Sonnet 5.5 plans; Haiku 5.5 triages and summarises) and pricing for all systems. Latency is wall-clock time from live API calls, so it carries the API's own variation.

## Reproducing

- **Every live call was recorded.** With the recordings, `LLM_MODE=replay pnpm eval test --system b1 --runs 3 --cassettes <dir>` reruns the suite offline, with no API key, and gives the same plans and results. Replayed timings are local time plus each call's recorded model time; the figures in this report come from the live runs.
- **Where the files are:** recordings and traces in `.askai-runs/2026-12-24-test-v4/recordings-v4.tgz`; merged reports in `.askai-runs/2026-12-24-test-v4/b1` and `b0plus`. Every saved file was scanned for API keys and auth headers; none were found.
- **To verify the scenarios themselves** (expected actions prove the expected state; doing nothing fails): `pnpm eval:verify test` → 105/105, all 50 modules covered.
