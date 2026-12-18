# Requirements Traceability Matrix

Sources:
- **B** = `HighLevel_Hiring_Assignment_Ask_AI_Framework.pdf` (brief, 7 pages)
- **C** = `ask-ai-50-modules-500-actions.pdf` (catalog, 14 pages)

Each row is one atomic, checkable requirement. **Evidence** is filled in during the final audit (C5.5): a file, test, report section or demo timestamp.
Implicit requirements (not stated word-for-word, but needed to meet a stated one) are marked *(implicit)*.

## 1. Setup & stack

| ID | Requirement | Src | Verified by | Evidence |
|---|---|---|---|---|
| R-01 | Backend is Node.js | B p2 | `packages/server` runs on Node 22 | |
| R-02 | Frontend is a Vue.js chat interface | B p2 | `apps/web` (Vue 3) | |
| R-03 | LLM provider and agent libraries of our choice; choice documented | B p2 | README "Architecture" + `config/pricing.json` | |
| R-04 | Catalog of exactly 50 modules × exactly 10 actions | B p2, C p1 | Catalog invariant test | |
| R-05 | Module and action names match the provided catalog | C p1–14 *(implicit)* | Invariant test against a fixture of the PDF names | |
| R-06 | Executable handler for all 500 actions | B p2, C p1 | 500-handler smoke test | |
| R-07 | Handlers return meaningful data or change stored state; never always-success | B p2, C p1 | Smoke test asserts output schema and state delta for writes | |
| R-08 | Stateful mock APIs + generated synthetic fixtures; no real HighLevel integration | B p2, C p1 | `packages/store`, seed script | |
| R-09 | Each action has typed inputs, a meaningful result, and validation | C p1 | Zod input/output on every action; smoke test runs one invalid input per action | |
| R-10 | Actions that change records update stored state | C p1 | Smoke test write-delta assertion | |
| R-11 | Destructive, bulk and externally visible operations require confirmation before execution | C p1 | Policy unit tests + eval scenarios with `confirmation: true` | |
| R-12 | Module/action registration is extensible; adding capabilities does not require rewriting the core agent | B p3 | README "Add module 51" walkthrough + test that registers an extra module | |
| R-13 | Reproducible reset/seed process | B p5 | `pnpm seed` gives a stable hash; `/admin/reset` | |
| R-14 | Install/run steps, including environment variables | B p6 | README Quick start + `.env.example`; clean-clone check | |

## 2. Chat & conversation

| ID | Requirement | Src | Verified by | Evidence |
|---|---|---|---|---|
| R-15 | Multi-turn conversations and follow-up requests | B p3 | Follow-up eval scenarios | |
| R-16 | Maintain relevant context, selected entities, filters and task progress | B p3 | Session-context unit tests + follow-up scenarios | |
| R-17 | Show useful progress while a workflow runs | B p3 | SSE step events; plan card in UI; demo | |
| R-18 | Final answer grounded in actual execution results | B p3 | Grounding check; response assertions in evals | |
| R-19 | Clearly report completed, failed and pending steps | B p2 | Failure scenarios with partial results | |
| R-20 | Ask a focused clarification when essential information is missing | B p2 | Ambiguous-category scenarios | |
| R-21 | Clarify without making users repeat information already available | B p4 | Scenario: second turn must not re-ask a known field | |
| R-22 | Handle unsupported requests honestly; never invent capabilities or results | B p2, p4 | Unsupported-category scenarios (no write actions, honest message) | |

## 3. Action understanding & selection

| ID | Requirement | Src | Verified by | Evidence |
|---|---|---|---|---|
| R-23 | Searchable catalog of all 500 actions | B p3 | Retriever + `/catalog` endpoint | |
| R-24 | Each action defines name, description, input schema, output schema, execution handler | B p3 | `ActionDef` type; invariant test | |
| R-25 | Select correct actions despite overlapping names/similar functionality across modules | B p3 | Overlap-trap scenarios; action-selection metric | |
| R-26 | Resolve entities and validate required parameters before execution | B p3 | Entity-resolution tests; param-accuracy metric | |
| R-27 | No hardcoded mappings from the example prompts | B p3 | Dev/test scenario split; code review; README statement | |
| R-28 | Handle explicit commands, indirect requests, typos and paraphrases | B p3–4 | Scenario categories + typo variants | |

## 4. Reasoning & execution

| ID | Requirement | Src | Verified by | Evidence |
|---|---|---|---|---|
| R-29 | Break complex requests into executable steps across multiple modules | B p4 | Multi-step scenarios (≥3 modules) | |
| R-30 | Respect dependencies, filters, exclusions and conditional logic | B p4 | Conditional scenarios with state assertions | |
| R-31 | Use prior results to inform subsequent actions | B p4 | DSL `$ref` tests; multi-step scenarios | |
| R-32 | Recognise when a request cannot be completed with available tools | B p4 | Unsupported scenarios | |
| R-33 | Read, search, create and update records from chat | B p4 | Direct scenarios per module | |
| R-34 | Combine data from multiple modules (e.g. search contacts → check appointments → filter → create tasks → summarise) | B p4 | Brief example as a scenario | |
| R-35 | Handle tool failures appropriately | B p6 | Failure scenarios with injected faults | |
| R-36 | Brief examples work: direct, indirect, complex, conditional, follow-up | B p1–2 | 5 named dev scenarios + demo | |

## 5. Latency, cost, quality

| ID | Requirement | Src | Verified by | Evidence |
|---|---|---|---|---|
| R-37 | Report p50 and p95 **time to first useful response** (a loading indicator does not count) | B p4 | Report table; TTFUR = first plan/result event | |
| R-38 | Report p50 and p95 **end-to-end completion** | B p4 | Report table | |
| R-39 | Latency reported separately for direct requests and complex workflows | B p4 | Report table split | |
| R-40 | Track input/output tokens, model calls, estimated cost per request **and per successful task**, retries included | B p5 | Tracer spans; report | |
| R-41 | Document model, pricing assumptions, cache behaviour and test conditions | B p5 | Report "Conditions" section + `config/pricing.json` | |
| R-42 | Measure correct action selection, parameter accuracy and end-to-end task success | B p5 | Eval metrics | |
| R-43 | Check actual output and final data state, not just whether the response sounds right | B p5 | State assertions in every write scenario | |
| R-44 | Optimise latency, cost and quality, and support the choices with measurements | B p4 | Baseline vs optimized + ablations | |

## 6. Evaluation

| ID | Requirement | Src | Verified by | Evidence |
|---|---|---|---|---|
| R-45 | At least 100 reproducible scenarios | B p5 | Scenario count in report | |
| R-46 | Scenarios span all 50 modules | B p5 | Coverage matrix | |
| R-47 | Categories: direct, indirect, multi-step, follow-up, ambiguous, unsupported, failure | B p5 | Coverage matrix by category | |
| R-48 | Expected outcomes and automated assertions per scenario | B p5 | Scenario schema | |
| R-49 | Separately smoke-test all 500 handlers | B p5 | Smoke test report | |
| R-50 | Compare a simple baseline with the optimized approach on the same scenarios | B p5 | B0 vs B1 table | |
| R-51 | Explain where speed or cost improved and any quality impact | B p5 | Report "Trade-offs" | |
| R-52 | State performance targets **before** running the benchmark | B p5 | `BENCHMARK_TARGETS.md` commit precedes first test-run commit | |
| R-53 | Report failures and missed targets alongside successes | B p5 | Report "Failures" + "Missed targets" | |
| R-54 | Benchmark the same task set for action selection, parameter correctness, final-state accuracy, latency and model/API cost | C p14 | Report columns | |
| R-55 | Execution traces included in deliverables | B p5 | `bench/runs/*/traces.jsonl` | |

## 7. Demo (2–5 min)

| ID | Requirement | Src | Verified by | Evidence |
|---|---|---|---|---|
| R-56 | Direct request completed through chat | B p6 | Demo timestamp | |
| R-57 | Indirect request interpreted correctly | B p6 | Demo timestamp | |
| R-58 | Complex workflow involving ≥3 modules | B p6 | Demo timestamp | |
| R-59 | Follow-up that changes the previous request | B p6 | Demo timestamp | |
| R-60 | Ambiguity or tool failure handled appropriately | B p6 | Demo timestamp | |
| R-61 | Latency, cost and quality results shown | B p6 | Demo timestamp | |
| R-62 | Length 2–5 minutes | B p6 | Video length | |

## 8. README must cover

| ID | Requirement | Src | Evidence |
|---|---|---|---|
| R-63 | Architecture and agent design | B p6 | |
| R-64 | Module catalog, action schemas, registration process | B p6 | |
| R-65 | Tool selection, context management, execution strategy | B p6 | |
| R-66 | What is real vs mocked | B p6 | |
| R-67 | How to run evaluations and reproduce results | B p6 | |
| R-68 | Latency, cost and quality trade-offs | B p6 | |
| R-69 | Known limitations; how the framework would scale beyond 500 actions | B p6 | |

## 9. Submission

| ID | Requirement | Src | Evidence |
|---|---|---|---|
| R-70 | GitHub repository | B p7 | |
| R-71 | Demo video | B p7 | |
| R-72 | README | B p7 | |
| R-73 | Evaluation dataset and benchmark report (latency, cost, quality) | B p7 | |

## 10. Evaluation criteria (how we are graded) → where we answer them

| Criterion (B p7) | Requirements |
|---|---|
| Agent design | R-12, R-23–R-34 |
| Quality & reliability | R-15–R-22, R-25–R-26, R-35, R-42–R-43 |
| Latency | R-37–R-39, R-44 |
| Cost efficiency | R-40–R-41, R-44, R-50–R-51 |
| Product & UX quality | R-11, R-17–R-20 |
| Completeness & code quality | R-04–R-14, R-45–R-49 |

## Ambiguities found (resolved in ASSUMPTIONS.md)
A-01 what counts as "useful" first response · A-02 "direct" vs "complex" for latency split · A-03 what counts as bulk · A-04 confirmation in automated evals · A-05 what the baseline is · A-06 "successful task" definition · A-07 the conditional example is in the brief's use cases but missing from the eval category list · A-08 time zone and "now" · A-09 which "available sales reps" means · A-10 what "draft" means for external messages · A-11 depth of the 500 handlers' realism · A-12 whether AI-assisted development is allowed (asked the recruiter; brief is silent).
