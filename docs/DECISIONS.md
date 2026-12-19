# Decision log

A running record of non-trivial choices: **what** we chose, **why**, **what else** we considered, and **what it costs**. Large architectural decisions also have an ADR in `docs/adr/`. Smaller ones live only here. Newest last.

---

## Day 1 (18 Dec)

### D-01 Plan-then-execute DSL instead of a ReAct loop → [ADR-001](adr/001-plan-then-execute.md)
- **Why:** the hard cases are set logic over lists. Code does that exactly. It takes 2–3 LLM calls instead of 6–12, and the plan is an early first useful response.
- **Alternatives:** a ReAct loop (kept as the baseline B0/B0+); module-router sub-agents (too many calls for cross-module work).
- **Cost:** we must build a validator, an executor and a bounded replan for data-dependent steps.

### D-02 Hybrid local retrieval (BM25 + local embeddings) → [ADR-002](adr/002-hybrid-local-retrieval.md)
- **Why:** 500 schemas don't fit a prompt. Local retrieval is ~10 ms and free, and its recall is measurable without an LLM.
- **Alternatives:** an embedding API (cost, latency, a network dependency); LLM-based module routing (an extra call, unrecoverable when wrong); all tools in context (token cost; infeasible).
- **Cost:** quality depends on action cards. We mitigate with diversity quotas, overlap groups and a `need_actions` escape hatch.

### D-03 Declarative modules + handler factories → [ADR-003](adr/003-handler-factories.md)
- **Why:** 500 handlers with consistent validation and errors, built in days, and extensible.
- **Alternatives:** hand-writing 500 handlers (inconsistent, slow); one giant generic CRUD handler (no domain guards, so it fails "meaningful" behaviour).
- **Cost:** a factory bug affects many actions. Contract tests were written first, and a 500-handler smoke test follows.

### D-04 In-memory seeded store + frozen clock → [ADR-004](adr/004-seeded-store-frozen-clock.md)
- **Why:** reproducible evals that assert on final state.
- **Alternatives:** SQLite (persistence we don't need, slower resets); Postgres (setup burden for reviewers).
- **Cost:** no persistence across restarts (stated limitation).

### D-05 Confirmation policy in code → [ADR-005](adr/005-code-driven-confirmation.md)
- **Why:** deterministic and testable. The LLM can't skip it.
- **Alternatives:** letting the planner decide when to ask (inconsistent); confirming every write (annoying, and it hurts latency).
- **Cost:** the bulk threshold (more than 3 records) is a judgment call, disclosed as A-03.

### D-06 Spike before building (dry run, no API key yet) → `spike/FINDINGS.md`
- **Why:** test the DSL and prompt before 500 actions depend on them. Findings F1–F8 changed the design (plan-time dates, `$last` refs, linking rule, business definitions in data).
- **Alternatives:** wait for the key (loses a day); skip the spike (the risk is found later, at a higher cost).
- **Cost:** no latency or token numbers yet. Those come from the live run.

---

## Day 2 (19 Dec)

### D-07 Gate 1 runs asynchronously
- **Decision (Aman):** start Day 2 without a blocking design review. Aman reviews DESIGN.md and types.ts in parallel, with decision notes kept for every non-trivial choice (this file).
- **Why:** the 5-day timeline. The locked-in conventions (Zod I/O, risk tags, minor-unit money, ISO dates, simulated externals) are standard and low-risk.
- **Alternatives:** a blocking 30-min walkthrough first; skipping the review.
- **Cost:** a late change to the conventions could touch many module files. Mitigated by the factories (most changes land in one place).

### D-08 Date resolution and filter evaluation live in `@askai/core`, shared by everything
- **Why:** "last week" and `gt` must mean the same in the DSL, in smart lists (M09) and in reports (M50). One implementation, one test suite. Includes DST-safe calendar arithmetic, Mon–Sun weeks and inclusive period ends.
- **Alternatives:** each module resolving its own dates (drift between modules); a date library such as Luxon or date-fns-tz (a dependency for ~100 lines we can test fully ourselves).
- **Cost:** ~150 lines we own. 16 tests cover them.

### D-09 Business definitions live in handler code, exposed as fields or filters
- **"Replied":** `M03.A03 Search leads` gets a derived filter `replied: boolean`, meaning an inbound message from the lead's contact after the lead was created. Lead results also carry `lastInboundAt`.
- **"Available":** `M49.A09 Get team workload` returns `available: boolean`, meaning the user is active and their open tasks are below the team capacity.
- **Why:** these are product definitions, not reasoning problems. Code makes them consistent run to run (spike F4/F5), testable, and shorter to plan (F6: fewer steps).
- **Alternatives:**
  - (a) The LLM joins conversations to leads by comparing timestamps. It can't do that reliably, and the DSL has no cross-list field comparison.
  - (b) A generic `join` operator in the DSL. Powerful, but more DSL surface and more planner errors.
  - (c) Definitions written into the prompt. They are untestable and still interpreted by the LLM.
- **Cost:** each definition is a product decision we must disclose (README). Appointments stay a separate cross-module step (exclude by contact), which keeps the brief's multi-module workflow honest.

### D-10 Team capacity is a catalog config value (default 15 open tasks), not a store field
- **Why:** the store's `teams` entity has no capacity field. A config value avoids churning the seeded store (and its hash) for one number.
- **Alternatives:** add `capacity` to the teams schema and seed (cleaner long term; a schema change touching the seed); hardcode it in the handler (hidden).
- **Cost:** one value for every team. Disclosed with A-09 and checked on the second seed.

### D-11 Handlers take ids only; name→id resolution happens in core
- **Why:** one entity resolver (search, then clarify on ambiguity) instead of 500 handlers each guessing names. It keeps handlers simple and makes "which Sarah?" a single tested path.
- **Alternatives:** accept names in every handler (inconsistent ambiguity handling, and duplicated search logic).
- **Cost:** the planner needs a lookup step or a `$resolve` hint for names. F6(b) will add name hints resolved by core, measured in the live run.

### D-12 Risk-tag rules (they decide when the user is asked to confirm)
- **external** = visible outside the business, or moves money: send / schedule outbound / publish / launch or resume a campaign / issue an invoice / send a quote / invite a user / publish a listing / execute a refund / record a payment / enable a trigger / publish a workflow.
- **destructive** = removes or irreversibly ends internal data: archive / delete / void / cancel / revoke / deactivate / merge / remove / disqualify / unpublish / retire option.
- **write** = everything else that changes state. **read** = no state change.
- **Why:** the catalog requires confirmation for destructive, bulk and externally visible operations. These rules apply that consistently across 500 actions.
- **Alternatives:** per-action judgment by whoever writes the module (inconsistent); one "dangerous" flag (loses the reason, which the confirmation card shows).
- **Cost:** some edge cases are debatable (e.g. "pause campaign" counts as write, not external). Listed in the module guide, and reviewed in C2.3.

### D-13 Module build: 5 agents in parallel by module range; no commits or store edits by agents
- **Why:** the 50 modules are independent once the factories exist, so parallel agents finish in a fraction of the time. Agents don't commit (concurrent commits would race) and don't edit the store or core (avoids conflicting edits). They report needed changes instead, and the lead applies them.
- **Alternatives:** one agent sequentially (slow); 10 agents (more coordination and review load than the 2-CPU workspace and review time justify).
- **Cost:** the lead's review becomes the bottleneck. A per-agent checklist in the module guide plus the C2.5 smoke test catches most issues.
