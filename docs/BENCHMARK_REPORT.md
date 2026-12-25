# Benchmark report

Ask AI (B1) against two baselines on the 105-scenario test set. The targets are in `BENCHMARK_TARGETS.md`, committed before each run. The final run's reports and recordings are in `bench/results/v4`; see "Reproducing" below.

## Headline (final run, v4)

| | Ask AI (B1) | B0+ | B0 |
|---|---|---|---|
| Task success | **90.8%** (286/315) | 76.2% (80/105) | 80.0% (24/30, subset) |
| Unseen scenarios (14) | **85.7%** (36/42) | 42.9% (6/14) | — |
| Conditional + multi-step | **92.9%** (92/99) | 81.8% (27/33) | 55.6% (5/9, subset) |
| First useful response p50 / p95 | **3.3 s** / **7.7 s** | 4.9 s / 12.1 s | 5.1 s / 17.1 s (subset) |
| Cost per successful task | **$0.0222** | $0.0884 | $0.208 (subset) |
| Model calls per request | 2.3 | 3.3 | 3.1 |

- **Runs:** B1 ran every scenario 3 times (315 runs), on commit `0e8f3ae`. B0+ ran once per scenario (105 runs), on the same commit. B0 ran once on a fixed 30-scenario subset in v2 (commit `3c4ce99`); it isn't rerun because it costs about $5 for 30 scenarios.
- **The run-to-run spread for B1:** 89.5%–92.4% across its three repeats.
- **Cost per successful task** = the cost of every run, failed ones included, divided by the runs that passed (A-06). B1: $6.36 ÷ 286. B0+: $7.07 ÷ 80.
- **Is the extra design worth it?** Before the run we wrote down that it isn't if B0+ comes within 5 points of Ask AI on task success and within 1.5× on both cost per successful task and p95 latency. It didn't come close on any of the three: 14.6 points lower on success, about 4× the cost per successful task ($0.0884 vs $0.0222), and p95 12.1 s vs 7.7 s.

## Targets: met or missed

Targets as committed for v4 (`0e8f3ae`; the v3 targets carried over, plus v4 expectations stated before the run). Nothing was lowered after a run.

| Measure | Target | v4 | v3 | |
|---|---|---|---|---|
| Task success, all 105 | ≥ 80% | 90.8% | 87.9% | ✅ |
| Unseen scenarios | ≥ 65% | 85.7% | 76.2% | ✅ (seen before; see the notes) |
| Direct requests | ≥ 90% | 90.5% | 85.7% | ✅ |
| Unsupported / failure scenarios | ≥ 90% / ≥ 75% | 100% / 92.9% | 100% / 88.1% | ✅ |
| First useful response, direct | p50 ≤ 2.5 s, p95 ≤ 5 s | 1.6 s / 5.1 s | 2.1 s / 6.5 s | ✅ / ❌ by 0.1 s |
| First useful response, all requests | p95 ≤ 8 s | 7.7 s | 9.1 s | ✅ |
| End to end, complex requests | p50 ≤ 8 s, p95 ≤ 12 s | 5.6 s / 13.0 s | 6.5 s / 13.9 s | ✅ / ❌ |
| Model calls per direct request | ≤ 2 | 1.7 | 1.8 | ✅ |
| Cost per request / per success | ≤ $0.018 / ≤ $0.025 | $0.0162 / $0.0222 | $0.0173 / $0.0246 | ✅ |
| Against B0+: overall | ≥ +10 points | +14.6 | +11.7 | ✅ |
| Against B0+: conditional + multi-step | ≥ +15 points | +11.1 | +5.1 | ❌ |
| Against B0+: cost per success | ≤ 50% | 25% | 33% | ✅ |
| Against B0+: first response p50 | ≤ B0+ | 3.3 s vs 4.9 s | 4.4 s vs 5.1 s | ✅ |
| v4: conditional + multi-step | ≥ v3's 89.9% | 92.9% | — | ✅ |
| v4: direct requests falling back to the planner | < 55 of 146 | 30 of 144 | 55 of 146 | ✅ |
| v4: direct first response p95 | < 6.5 s | 5.1 s | — | ✅ |
| v4: planner call p50 | ≤ 3.5 s | 2.2 s | 3.2 s | ✅ |
| Repair rounds across 3 runs | < 10 | 15 | 13 | ❌ |

**Missed:**
- direct first-response p95, by 0.1 s;
- complex end-to-end p95: 13.0 s against 12 s;
- the conditional + multi-step margin over B0+: +11.1 against +15;
- repair rounds: 15 against fewer than 10.

**On the margin over B0+:** B0+ is a tool-calling loop. It sees each action in full and reacts to every result, which suits this kind of work, so the gap is smaller here than the target hoped. B1 is still ahead on both: conditional 92.9% vs 85.7%, multi-step 93.0% vs 78.9%, at a quarter of the cost per success.

**Against B0** on the 30 scenarios it ran, B1 v4 is well ahead on conditional + multi-step. That's only 9 scenarios, run once, and B0 ran on the v2 checks, so treat it as indicative, not as a measured target.

## By category

| Category | Scenarios | B1 v4 | B1 v3 | B0+ v4 |
|---|---|---|---|---|
| Ambiguous | 9 | 81.5% | 88.9% | 66.7% |
| Conditional | 14 | 92.9% | 85.7% | 85.7% |
| Direct | 21 | 90.5% | 85.7% | 85.7% |
| Failure | 14 | 92.9% | 88.1% | 85.7% |
| Follow-up | 12 | 94.4% | 83.3% | 50.0% |
| Indirect | 10 | 80.0% | 83.3% | 50.0% |
| Multi-step | 19 | 93.0% | 93.0% | 78.9% |
| Unsupported | 6 | 100% | 100% | 100% |

- **Biggest gains over v3:**
  - follow-up, +11.1 points: a reply keeps the question's candidates;
  - conditional, +7.2: stages by name, and every write gets its lookups;
  - direct, +4.8: more direct requests stay on the fast path (see Latency).
- **Ambiguous fell 7.4 points.** ambiguous-06 and ambiguous-09 dropped to 2/3, and ambiguous-08 stayed 0/3. In ambiguous-06 the agent answered with the membership plans it found instead of asking which one. These look like run-to-run variation, but that isn't proven.
- **Indirect fell 3.3 points**, all from indirect-06 (2/3 → 0/3), a regression caused by a v4 change; see Failures.

## Action selection and parameters

| | Action recall | Forbidden action used | Parameter accuracy |
|---|---|---|---|
| B1 v4 | 96.4% (460/477) | 1.7% of runs (3/177) | 92.8% (128/138) |
| B1 v3 | 92.7% (442/477) | 1.7% (3/177) | 89.9% (124/138) |
| B0+ v4 | 85.5% (136/159) | 3.4% (2/59) | 80.4% (37/46) |

Recall counts required actions planned or executed; parameter accuracy counts expected arguments matched.

## Latency

| Path | First response p50 / p95 | End to end p50 / p95 |
|---|---|---|
| Fast path (triage plans it), 126 requests | 1.4 s / 1.8 s | 1.5 s / 2.5 s |
| Planner, 267 requests | 4.0 s / 8.9 s | 5.0 s / 11.0 s |

**Where the time goes** (share of end-to-end time, all requests):
- the planner call, 46%;
- triage, 33%;
- the read summary, 15%;
- retrieval, preview and execution together, under 2%.

**Why it fell since v3** (all-requests p95 9.1 s → 7.7 s):
- **More requests stay on the fast path.** Triage often wrote `$s1.id` for the one record an `expect: "one"` lookup found, which a list result doesn't have. Code now rewrites that to the record's field, so direct requests falling back to the planner dropped from 55 to 30, each saving 3–4 s.
- **The planner call itself got faster:** p50 3.2 s → 2.2 s, p95 6.4 s → 5.5 s. Candidates past the top 15 now get brief cards (no description); on a long request that's 1.8k fewer tokens. That more than offsets the extra lookups now included for every write.

**What's left, and the levers for it:**
- **Complex p95 (13.0 s)** comes from long plans plus repairs and replans: 15 repairs and 13 replans across the 3 runs, against 13 and 8 in v3.
- **Triage** is now a third of the time.
- **Untried:** streaming the read summary into the reply.
- **Tried and rejected:** a shorter triage output. It would cut 22% of what triage writes, but when a direct request falls back to the planner, the planner's search uses that output.

## Failures (final run)

29 failed runs. By first failure type: wrong behaviour 16 (mostly an unneeded clarify, or a plan instead of a question), wrong final state 9, missing action 4.

**Never passed (4 scenarios, 12 runs):**

| Scenario | What happened |
|---|---|
| ambiguous-08 | Changed the default price without asking which of two prices was meant (also fails for B0+) |
| failure-02 | Added a `status: published` filter nobody asked for, so it couldn't find the draft course and say it was unpublished |
| indirect-06 | **Regression from v4:** reassigned Jerald's urgent ticket to the least-loaded person overall, not a support agent (details below) |
| indirect-08 | "That offer is still up" → didn't connect it to unpublishing the landing page (wording gap, D-56; also fails for B0+) |

**The indirect-06 regression:** Get team workload used to require a team, so for a ticket the planner listed the Support team. v4 made the team optional (so "available sales reps" takes one call), and here the planner called it with no team and no role, which lists everyone. It's fixed in `82f8641`, after the run: the action now requires a team or a role, so an empty request is refused and the repair round picks the group. **The fix has no supporting run.** The v4 numbers above don't include it, and it hasn't been measured on the test set.

**Other changes after the run,** found while trying the agent in the UI (D-61, D-62). None has a supporting live run. A replay on the final code gives the same results as the recorded run, apart from the one near-tie in direct-22.
- **Summaries of long plans** are a short list, with times in business time only (D-61).
- **A single value given where an action wants a list** is wrapped into one, so a lookup referenced as one record still works (D-62).
- **Quote to cash:** converting a quote records the customer's acceptance first, and closing a deal always offers the deal search (D-62).
- **UI:** formatted replies, drafted text shown in full under its step, readable previews, and a message box that grows with the text.

**Varied across the 3 runs (15 scenarios):** ambiguous-06, ambiguous-09, conditional-04, conditional-12, conditional-14, direct-03, direct-06, direct-15, direct-23, followup-05, followup-12, multistep-05, multistep-15, multistep-16, multistep-18.

## History

| Run | Commit | Suite | Success | Conditional + multi-step | Unseen | First response p50 / p95 | Cost per success |
|---|---|---|---|---|---|---|---|
| v1 | `42f6725` | 104 | 73.1% | 77.8% | (5 scenarios) | 3.7 s / 8.4 s | $0.0329 |
| v2 | `3c4ce99` | 105 | 81.9% | 78.8% | 57.1% | 3.9 s / 8.3 s | $0.0222 |
| v3 | `8805448` | 105 | 87.9% | 89.9% | 76.2% | 4.4 s / 9.1 s | $0.0246 |
| v4, final | `0e8f3ae` | 105 | **90.8%** | **92.9%** | **85.7%** | **3.3 s / 7.7 s** | **$0.0222** |

- **v1 met its own targets** on success (≥ 70%) and cost ($0.020 per request, $0.033 per success). It missed two latency tails: direct p95 5.5 s (target 5 s) and all-requests p95 8.4 s (target 8 s).
- **The suite changed between v1 and v2** (8 retired, 5 replaced, 9 added; D-53). On the 96 scenarios common to v1–v3: 70.8% → 83.0% → 87.8%.
- **v3 → v4:** most changes came from a 12-module request tried live in the UI (D-59). Long requests had been losing the lookups their writes need, and the planner asked the user rather than searching for them.

## Conditions

- **Models:**
  - Ask AI plans with `claude-sonnet-5-5`, and triages and summarises with `claude-haiku-5-5`;
  - both baselines use `claude-sonnet-5-5`;
  - extended thinking is off, and these models take no temperature setting, so runs vary (A-17).
- **Prices,** USD per million tokens, from Anthropic's pricing page (`config/pricing.json`):

| Model | Input | Cache write (5 min) | Cache read | Output |
|---|---|---|---|---|
| claude-sonnet-5-5 | 2.00 | 2.50 | 0.10 | 10.00 |
| claude-haiku-5-5 | 0.10 | 0.125 | 0.01 | 0.50 |

- **Cost** is computed per model call from the token counts the API returns, at those prices, and summed per request.
- **Prompt caching:**
  - **Ask AI** marks each call's instructions (the rules, the plan language and, for triage, the module directory) as cacheable for 5 minutes. The candidate cards and the conversation come after that point, so they're never cached. Per request in v4, 6.7k of about 18k input tokens were read from cache, and cache writes averaged 18.5 tokens: the instructions were almost always already cached.
  - **B0+** caches its instructions and tool list. Its tool list changes with every request's search, so it writes much more: per request, 28.3k tokens read and 11.9k written. **B0** has no caching.
- **Retries:**
  - repair, replan and `need_actions` rounds are separate model calls, counted in calls, tokens and cost;
  - actions retried after an injected timeout or rate limit cost no tokens; their time counts in latency;
  - the Anthropic SDK retries a failed HTTP call itself; failed attempts aren't billed, and their time counts in latency.
- **Data and clock:**
  - an in-memory store seeded with 42, reset before every scenario run;
  - the clock frozen at 2026-12-17 10:00 Asia/Kolkata, so "last week" and "tomorrow" are the same days in every run.
- **Search:** local embeddings (bge-small, run on the CPU, cached after the first start) plus BM25. The same retriever serves all three systems.
- **Runs:**
  - live API calls from one machine, each scenario run on a fresh store;
  - the eval confirms automatically when a confirmation is expected, so no human wait is included;
  - each version's targets were committed before its run.

## How each metric is measured

**What a request and a run are.** A **request** is one user message, including its confirmation round if it had one. A **scenario run** is one pass through a scenario's turns on a fresh store.

**Latency:**
- **First useful response (TTFUR)** is the time from sending a message to the first event the user can read or act on: a plan card (including one waiting for confirmation), a question, an "I can't do that", or a final answer (A-01, A-20). Spinners and status lines don't count.
- **End to end** is the time from sending a message to its last event, including the run after the automatic confirmation.
- **Percentiles** are nearest-rank, over requests.
- **Direct vs complex** uses each scenario's labelled category, not the agent's own routing. Complex = multi-step + conditional (A-02).

**Usage and cost:**
- **Model calls, tokens and cost** per request are summed from that request's trace spans: one span per model call, with its input, output, cache-read and cache-write tokens.
- **Cost per successful task** = the cost of every run, failed ones included, divided by the number of runs that passed (A-06).

**Quality:**
- **Task success:** a run passes only if every check in the scenario passes (A-06):
  - the outcome kind (plan, question, answer or refusal) and whether a confirmation was asked;
  - the required and forbidden actions, and the expected parameters;
  - the reply's wording checks;
  - **every assertion on the final state of the store.**

  So a reply that sounds right but leaves the wrong data fails. `pnpm eval:verify` proves the state checks matter: each scenario's expected actions must pass them, and doing nothing must fail at least one.
- **Action recall** = required actions that were planned or run, over required actions. A turn that ended on an accepted question or refusal isn't counted.
- **Forbidden-action rate** = runs that used an action the scenario forbids, over runs whose scenario forbids one.
- **Parameter accuracy** = expected arguments matched, over expected arguments checked, using the arguments the action actually received after refs and dates were resolved. **It covers only the arguments a scenario states exactly:** 33 test scenario turns, mostly ids, dates and amounts. Every other argument is checked through its effect: a wrong owner, date or amount fails the state assertions.
- **Spread:** each B1 repeat is scored separately (runs 1, 2 and 3 of every scenario), and the report gives the mean with the lowest and highest.

## How far to trust these numbers

- **The test set shaped the agent up to v3.** Fixes after v1 (D-51–D-54) and after v2 (D-55, D-56) came from diagnosing test-set failures. They're general (no scenario wording in code; CLAUDE.md rule 1), but 91 of the 105 scenarios are no longer unseen by us. Read the results as "after fixing failures found on this test set".
- **The v4 changes did not come from the test set.** They came from the dev set (D-57) and from live UI testing (D-59: a 12-module request, capability questions, the server start-up).
- **The unseen subset** (14 scenarios) was held out until v2, where it scored 57.1%: that stays the held-out number. Later runs (76.2%, 85.7%) are labelled as seen, though no change was aimed at them.
- **The test set changed once, stricter.** Ten scenarios that send messages also check the recipient (test set v2, D-58), from v3 on.
- **Baselines ran once each.** B0+'s figures carry more noise than B1's three-run means: one scenario is about 1 point overall, and about 3 points on conditional + multi-step. B0+ was rerun for v4 because the shared catalog changed; it scored the same overall (76.2%) both times.
- **Some passes are generous.** Eight scenario turns accept a clarifying question as well as a plan, and any question counts. In 5 B1 runs (test-indirect-01 twice, test-indirect-03 three times), the agent looked up the wrong kind of record, found nothing, and asked about it, where a plan was possible. These count as passes. Counted as failures, B1 is 281/315 (89.2%), 13 points above B0+. B0+ never asked on these turns, so it gained nothing from this.
- **Latency is wall-clock time** from live API calls, so it carries the API's own variation (see Conditions).

## Reproducing

- **The final run's reports and recordings** are in `bench/results/v4`: both systems' full reports, and every model request and reply with one trace per scenario run. They were scanned for keys and auth headers; none were found.
- **To replay it:** `pnpm eval:replay` reruns both systems on the recordings, with no API key and no cost. It uses tag `benchmark-v4`, which is the measured commit `0e8f3ae` plus replay that works on another machine (D-60). Model replies come from the recordings; validation, policy, execution and every check run live. On a different machine from the one that recorded it: B1 285/315 against the recorded 286 (314 of 315 runs with the same outcome), and B0+ 80/105 (all 105 the same).
- **Timings in a replay** are local time plus the recorded model time; the latency figures in this report come from the live runs.
- **Earlier runs (v1–v3)** are summarised in the History table; their raw files aren't committed.
- **To verify the scenarios themselves** (expected actions prove the expected state; doing nothing fails): `pnpm eval:verify test` → 105/105, all 50 modules covered; `pnpm eval:verify dev` → 31/31.
