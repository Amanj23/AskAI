# Architecture options

Problem: natural language → correct actions among 500, across modules, with dependencies, filters, exclusions, follow-ups, clarifications and confirmations. Latency, cost and quality matter equally (R-44).

Shared by all options: the action registry, the in-memory store, the hybrid local retriever (BM25 + local embeddings) and the tracer. The options differ in **how the LLM drives execution**.

---

## Option 1: ReAct loop over retrieved tools
For each turn: retrieve top-k (~30–40) actions → give their JSON schemas to one strong model as tools → the model calls a tool, sees the raw result, calls the next, until done → final answer.

- LLM calls: direct ≈ 2 (call + answer). Complex ≈ 1 per step + 1 (often 6–12).
- Latency: grows linearly with steps. Each turn re-sends the history and the growing tool results. Complex p95 is likely 20–40 s.
- Cost: input tokens grow quadratically with steps because raw results (e.g. 40 leads × 300 tokens) are re-read on every turn.
- Quality: very adaptable (it sees data before deciding). But exclusions and set logic ("leads with no reply and no appointment") are done by the LLM reading lists, which is error-prone for more than ~20 items. It may also hallucinate counts.
- Build effort: lowest.
- This is our **baseline B0**.

## Option 2: Plan-then-execute with a typed DSL (chosen)
Triage (small model) → retrieve → **one** planner call (strong model) emits a typed plan (a DAG of action steps + deterministic operators: filter, exclude, forEach, assign_round_robin, if) → code validates it, resolves entities and dates, applies the confirmation policy → a deterministic executor runs it, passing result *handles* (not raw data) between steps → summary from the execution ledger (a template, or a small model).

- LLM calls: direct ≈ 1 (fast path: triage selects and fills the single action). Complex ≈ 2–3 (triage + planner + optional summary), +1 on replan.
- Latency: the plan streams as the first useful response (~2–4 s). Execution runs in code (milliseconds per mock call), with independent steps in parallel.
- Cost: the planner sees schemas for ~15–20 actions + compact context; results never enter the prompt. Static prefix is prompt-cached.
- Quality: set logic and conditions are exact (code). Weakness: steps whose shape depends on data the planner hasn't seen yet. Mitigation: `replan` after data-dependent reads, capped at 1.
- Follow-ups: the plan is data, so a follow-up is a patch (pending) or a delta (executed, via the ledger).
- Build effort: medium-high (DSL, validator, executor, patcher).

## Option 3: Module-router with per-domain sub-agents
A router model classifies to 1–3 domains (CRM, Messaging, Scheduling, Commerce, Content, Learning, Admin). Each domain has its own sub-agent (a ReAct loop with only its ~60–100 tools). An orchestrator model coordinates cross-domain tasks by messaging sub-agents.

- LLM calls: direct ≈ 2–3. Complex ≈ 6–15 (router + orchestrator + several sub-agent loops).
- Latency/cost: worst of the three for cross-module tasks. The brief's headline examples are all cross-module.
- Quality: good in-domain tool precision. Context hand-off between agents is lossy. Hard to evaluate and debug.
- Scales organisationally (teams own domains), which is useful in the "beyond 500 actions" discussion, but overkill here.
- Build effort: high.

---

## Comparison

| | Opt 1 ReAct | **Opt 2 Plan-DSL** | Opt 3 Sub-agents |
|---|---|---|---|
| LLM calls, direct | ~2 | **~1** | ~2–3 |
| LLM calls, complex | 6–12 | **2–3** | 6–15 |
| First useful response, complex | late (first tool result) | **early (plan)** | late |
| Exclusions / conditions | LLM judgment | **code, exact** | LLM judgment |
| Adapts to unseen data | **best** | needs replan | good |
| Follow-up modification | re-run (duplicate risk) | **patch / delta** | re-run |
| Build effort in 5 days | **low** | medium-high | high |

## Decision
**Option 2, with Option 1 implemented as the baseline B0.**
1. The brief's hardest examples (complex, conditional, follow-up) are set logic over lists. Code does that exactly and cheaply; LLMs do it neither.
2. 2–3 LLM calls instead of 6–12 is the largest single lever on both latency and cost, and the plan gives an early first useful response.
3. A plan is data, so follow-ups, confirmations and the execution ledger fall out naturally. This is where the brief's UX criteria are graded.

Option 3's ideas reappear in the README's "scaling beyond 500 actions" section (sharding the catalog per domain), not in the build.

Known risk to manage: planner JSON validity and data-dependent steps. These are covered by the planner spike (D-06), the validator with one repair attempt, and a bounded replan.

## Independent red-team review (separate agent, 18 Dec) and what changed

| Objection | Change made |
|---|---|
| B0 looks like a straw man | Added **B0+** (cached, truncated results, top-20 tools). Report B0, B0+, B1 (A-05) |
| Planner filters on fields it hasn't seen | Entity cards with real fields and enum values; prefer catalog actions that answer the condition; read-then-replan (DESIGN 4.1) |
| DSL too closed | Added `dedupe`, `group_count` and date comparisons; the scenario format was checked against the DSL before the scenarios were written |
| Overlap traps fall outside top-k | Module-diversity quota, overlap groups, `need_actions` escape hatch (DESIGN 4.1) |
| Executed follow-ups create duplicates | Idempotency keys on writes; compensating writes always confirmed (DESIGN 4.2, 5) |
| Plan card + confirm card feels like two prompts | Merged into one card (DESIGN 5, A-20) |
| Mid-plan failure semantics unspecified | Dependent steps skipped; retries only on retryable reads and idempotent writes; per-item reporting (DESIGN 4.2) |
| Auto-confirm hides cancel/edit bugs | At least 6 cancel/edit scenarios (A-04) |
| Lopsided variance (B1×3 vs B0×1) | B0/B0+ ×3 on a 30-scenario subset (A-17) |
| Thresholds tuned to the seed | Disclosed, plus a second-seed run (A-09) |
| Recruiter answer claimed before it exists | README says "no response received" until a reply is recorded (A-12) |
| Cold start hidden | Cold and warm TTFUR reported (A-14) |
| No explicit held-out set | Dev/test split (A-18) |
| Ablations undefined | Five named ablations (A-19) |
| Targets-before-run only by timestamp | Ancestor-commit check (A-21) |
| Replan cap may be too low | Measured with cap 0/1/2 (A-19, ablation 4) |
