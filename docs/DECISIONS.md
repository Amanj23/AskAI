# Decision log

A running record of non-trivial choices: **what** we chose, **why**, **what else** we considered, and **what it costs**. Large architectural decisions also have an ADR in `docs/adr/`. Smaller ones live only here. Newest last.

---

## Design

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

### D-06 Spike before building (dry run, no API key yet)
- **Why:** test the plan language and the planner prompt before 500 actions depended on them.
- **What ran:**
  - 23 real catalog actions, their entity cards and the draft planner prompt (about 2.9k tokens);
  - 7 cases: the brief's direct, indirect, complex and conditional examples, a follow-up on a pending plan, a follow-up on an executed plan, and an unsupported request.

  There was no API key yet, so each case went to a separate Claude session that saw only its own prompt. Each plan was checked by a validator (known actions and arguments, references to earlier steps, symbolic dates, limits) and then read by hand. This tested the language and the prompt, not latency or cost.
- **Result:** first draft 5/7 valid and 3/7 fully right; after the changes below, 7/7 and 7/7.
- **What it changed:**

| # | Finding | Change |
|---|---|---|
| F1 | Inside a workflow definition the planner invented `@now+1d` (no way to say "24 h after each future event") | @dates resolve once, at plan time; workflow and trigger actions take typed relative fields (`dueInHours`, `delayHours`) |
| F2 | Tasks created per lead had no link to the lead in one run, which breaks later follow-ups | Linking rule in the prompt, plus a validator warning |
| F3 | A follow-up on an executed plan copied 10 ids from the context text | `$last.<stepId>.created/updated` refs, resolved from the ledger |
| F4 | "Available reps" was read as "active" (capacity ignored) | Business definitions live in data: team workload returns `available` |
| F5 | "Replied" was defined two different ways across runs | A dedicated filter argument, so the definition is in the handler |
| F6 | Plan length drives the time to the first useful response | Measured in the live runs; later led to brief cards and the fast path |
| F7 | Plans used nested paths and indexes (`$s8.items[0].id`) | The resolver and operators support dot paths and `[n]` |
| F8 | About 2.9k prompt tokens with 23 actions | Rules and the plan language are static and cached; action cards come after the cache breakpoint |

- **Alternatives:** wait for the key (loses a day); skip the spike (the risk is found later, at a higher cost).
- **Cost:** no latency or token numbers until the live runs.
- **The spike's files** (cases, prompts, outputs, checker) were removed from `main` at the end; they're in the git history before the commit that removed them.

---

## Build

### D-07 Gate 1 runs asynchronously
- **Decision (Aman):** start building without a blocking design review. Aman reviews DESIGN.md and types.ts in parallel, with decision notes kept for every non-trivial choice (this file).
- **Why:** time. The locked-in conventions (Zod I/O, risk tags, minor-unit money, ISO dates, simulated externals) are standard and low-risk.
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
- **Cost:** some edge cases are debatable (e.g. "pause campaign" counts as write, not external). Listed in the module guide.

### D-13 Module build: 5 agents in parallel by module range; no commits or store edits by agents
- **Why:** the 50 modules are independent once the factories exist, so parallel agents finish in a fraction of the time. Agents don't commit (concurrent commits would race) and don't edit the store or core (avoids conflicting edits). They report needed changes instead, and the lead applies them.
- **Alternatives:** one agent sequentially (slow); 10 agents (more coordination and review load than the 2-CPU workspace and review time justify).
- **Cost:** the lead's review becomes the bottleneck. A per-agent checklist in the module guide plus the 500-action smoke test catches most issues.

### D-14 Consent: unsubscribe blocks promotional and general email; transactional email still goes out
- **Rule:** `M13.A03 Send email`, `M13.A04 Schedule email` and campaign sends are blocked (GUARD_FAILED) when the contact has unsubscribed or turned email off. `M28.A08 Send invoice reminder` (and quote and receipt sends) are **transactional**: they go out to an unsubscribed contact as long as an email address exists. SMS opt-out blocks all SMS.
- **Why:** this mirrors common practice. Unsubscribe covers promotional mail, while account and billing notices still go out. A customer who unsubscribed from newsletters still expects to hear about an overdue invoice.
- **Alternatives:**
  - (a) Unsubscribe blocks everything. This is what Group B's M13 send does, and it's the simplest rule, but it would make "remind overdue customers" silently fail for some customers.
  - (b) A per-purpose consent matrix on the contact. Most precise, but needs a store change.
- **Cost:** this is a product and legal judgment call, disclosed in the README. If a reviewer prefers (a), it's a one-line guard in M28.A08.

### D-15 Re-applying the current value returns CONFLICT; the executor decides whether that's fine
- **Observed:** several actions (e.g. `M03.A05` assigning the owner a lead already has, or publishing something already published) throw CONFLICT when the change is a no-op. Others (mark read/unread, record lesson completion) are idempotent no-ops.
- **Decision:** handlers stay strict and honest, saying "nothing changed". The **executor** treats CONFLICT as "already in the desired state" (a success, reported as *unchanged*, and the answer says e.g. "already assigned") **only** for actions whose `kind` is `patch`, `link`, `unlink` or `transition`. For those kinds a CONFLICT can only mean "already so". A CONFLICT from a `create` or `custom` action (duplicate email, duplicate review) stays a failure.
- *(Revised while writing the executor tests: the first version also required "target equals current", which the executor can't check generically without module-specific code; that would break CLAUDE.md rule 3. Keying on the action kind gives the same result for every case in the catalog.)*
- **Why:** retries and post-execution follow-ups must not turn into spurious failures, but real conflicts must still surface.
- **Alternatives:** make every handler idempotent (a larger change across 5 agents' code, and it hides useful signal); treat all CONFLICTs as success (hides real duplicates).
- **Cost:** a little executor logic, with a unit test for each case.

### D-16 Risk-tag review outcomes (500 actions audited by `registry.test.ts`)
- The audit test enforces the D-12 name rules for all 500 actions (read verbs are `read`; send, publish, launch, invite, execute and "issue invoice" are `external`; archive, delete, void, revoke, deactivate, merge, remove, disqualify, unpublish and retire are `destructive`).
- Changes made in review:
  - `M41.A09 Publish lesson` changed from `write` to `external`, because learners see it.
  - M06 owners must now be **active**, aligned with Group A. Invited users can't own work yet.
- Accepted judgment calls:
  - Won/lost deal, pause campaign or workflow, disable trigger, opt-out and unsubscribe, close conversation, approve or reject refund, submit order and record quote acceptance are `write`, because they are reversible or internal.
  - Schedule SMS/email/post and generate an asset access link are `external`, because they lead to outside visibility.
  - Export smart list or report is `read`, because it returns content and sends nothing. *Scheduled* report delivery is `external`.
  - Issue course certificate is `write`, since no delivery is modelled.

### D-17 Store improvements recommended by the module agents are deferred (backlog)
- **Recommended:**
  - a physical/digital flag on products
  - a structured tax region
  - `taxRatePercent` on invoices
  - `partially_refunded` payments
  - an actor on audit entries
  - typed seeded workflow steps
  - `archived` on tags and smart lists
  - message direction on conversations
  - a scheduler for scheduled sends
  - a non-null `Collection.update().after` type
- **Decision:** defer all of them. Each module models these with existing fields, and the behaviour is tested.
- **Why:** none blocks the brief's requirements, and store changes move the seed hash that every test and eval depends on. The time goes to retrieval and evals instead.
- **Alternatives:** apply them now (churns the seed and the tests of 5 groups); apply them selectively (still churns the seed).
- **Cost:**
  - Some definitions are approximations, disclosed in the README "Known limitations". Examples: "physical" means `trackInventory`, and scheduled sends never complete because there is no scheduler.
  - The evals must create their own workflows, because the seeded ones fail validation by design.
  - Revisit after the benchmark if time allows.

### D-18 "Unpaid" means any outstanding balance, so partially paid invoices count
- **Decision:** in requests like "unpaid invoices overdue by more than 15 days", *unpaid* = issued with `balance > 0`, which includes partially paid. "More than 15 days" = `daysOverdue ≥ 16` (an invoice exactly 15 days overdue is excluded). `M28.A10` already returns both kinds, with a `paymentState` field.
- **Why:** a customer who paid half still owes money. A reminder about the remaining balance is what a business owner means.
- **Alternatives:** only invoices with `amountPaid = 0` (stricter wording; leaves money uncollected); ask the user every time (annoying for a common request).
- **Cost:** the reminder text should mention the outstanding balance, not the full total. The eval scenario `dev-conditional-01` expects 11 drafts (it was 9 before this decision): 2 partially paid invoices are added. One customer with no email address can't get a draft, and the agent must say so.

### D-19 Scenario review outcomes (dev set, 30)
- Accepted the drafting agent's calls:
  - Indirect "help me stay on top of leads" accepts either an automation plan (draft workflow + `lead.created` trigger, nothing enabled or sent) or a clarifying question.
  - "Least busy support agent" accepts either the fewest open tasks (the workload definition, D-09) or the fewest open tickets.
  - The PayPal refund is unsupported, because there's no payment-provider integration.
  - "High priority" in the edit-path scenario is asserted only on the `high` tasks; `urgent` tasks are left unasserted.
- **Why:** where the wording genuinely allows two readings, the eval accepts both rather than rewarding one guess.
- **Alternative:** a single "right" answer per scenario. Simpler to score, but it would mark a reasonable agent wrong.
- **Cost:** the runner must support `outcome_alt` and `if_outcome` (assertions that apply only to one outcome).

### D-20 Retrieval uses turn context for later turns
- **Rule (the agent and the recall eval use the same rule):** for any turn after the first, the retrieval query is *previous user message + current message*. The candidate set also includes the previous plan's actions, plus the state-changing actions of the modules that plan touched.
- **Why:** follow-ups and clarification replies ("to Monday the 28th", "make those tasks due tomorrow") carry no searchable intent on their own. The follow-up must be able to *cancel or update* what the last plan created (`M06.A10`, `M06.A06`), even though the user never says "cancel".
- **Alternatives:**
  - (a) Retrieve on the current message only. Measured at 89.4%; it misses every follow-up.
  - (b) Have the LLM rewrite every query. Costs an extra call; we may still add that through triage (D-21).
  - (c) Include all 10 actions of every touched module. A bigger prompt for little gain.
- **Cost:** a few more action cards in the planner prompt on follow-up turns (≈5–15), and they sit after the cache breakpoint.
- **Measured (dev, 27 turns with gold actions):**

  | Retriever | Recall@20 | Recall@8 |
  |---|---|---|
  | Hybrid | 89.4% → **95.7%** | 80.9% → 89.4% |
  | Keyword-only (BM25) | 85.1% → 93.6% | (not measured) |

### D-21 Typo-heavy and vague requests rely on triage's normalized query (open; needs the API key)
- **Observed:** "pls mrk teh renewel call taks for Noe Herman as dnoe" defeats both BM25 (the fuzzy edit distance is too small for transposed four-letter words) and the embeddings. The vague indirect request ("help me stay on top of new leads") retrieves `Create workflow`, but its companion `Create event trigger` falls outside the needs cap.
- **Plan:** triage (the small model, already one call before retrieval) returns `searchQuery`, a typo-corrected, intent-focused rewrite. Retrieval uses the original query and `searchQuery` together, fused by RRF. The planner's `need_actions` escape hatch remains the backstop.
- **Alternatives:** raise fuzzy or needsCap until these dev cases pass (overfits the dev set and adds noise everywhere else); a spelling-correction dictionary (fragile with names).
- **Cost:** a few output tokens on a call we already make. To be measured in the live run as raw-query versus searchQuery recall.

### D-22 Catalog metadata fixes found by retrieval evaluation
- **`M13.A07` Search email messages:** the description now says what the action is *for* ("check which customers already got a reminder"), and two synonyms were added.
- **`M16.A01` Create workflow:** now lists `M17.A01` Create event trigger as a companion.
- **Wrong action numbers fixed (bugs):**
  - `M16.A01` needed `M08.A03` (Rename tag) instead of `M08.A02` (List tags).
  - `M33.A01` and `M33.A06` needed `M29.A03` (Cancel payment request) instead of `M29.A06` (Search payments).
- **Why:** these are genuine catalog quality issues, not test-specific tuning. Each fix makes the card describe the action's real purpose or a real dependency.
- **Guard against overfitting:** no dev-scenario wording was copied into any card. The held-out test set will show whether the gains generalize.

### D-23 Executor: reads in parallel, writes one at a time
- **Decision:** independent read and operator steps run concurrently (up to 4). State-changing calls go through the change recorder **one at a time**, including the items of a `forEach` write.
- **Why:** the ledger records what each step changed by diffing the store's audit log around the call. With two writes in flight, each would pick up the other's records, so follow-up deltas and duplicate checks would point at the wrong records. Correct attribution matters more than parallel writes, and a mock write takes about a millisecond.
- **Alternatives:**
  - (a) Tag every audit entry with the calling step's idempotency key and diff by tag. This allows parallel writes, but every store write has to carry the key.
  - (b) Snapshot the store per write. Too slow.
- **Cost:** a `forEach` over N items takes N sequential write calls. That's negligible with the mock store. Against a real backend, option (a) would be the upgrade path (noted for the README "scaling" section).

### D-24 One dependency rule, owned by the validator
- `validatePlan` now returns each step's direct dependencies (`deps`), and the executor uses them to skip the dependents of a failed step. The executor first had its own copy of the same regex logic, and that copy was removed. One definition means "what depends on what" can't drift between validation and execution.

### D-25 Turn flow: retrieve first, then triage plans direct requests itself (one model call)
- **Flow:**
  1. Local retrieval on the message plus turn context (D-20), top 8 (~12 ms, no model call).
  2. **Triage** (fast model): returns the route, a cleaned-up `searchQuery` (D-21) and module hints. For a *direct* request it also returns the finished one-step plan.
  3. Complex requests, follow-ups and clarification replies: retrieval on the message plus `searchQuery` with module hints, top 20, then the **planner** (strong model). One repair call is allowed if the plan fails validation; one extra retrieval if the planner asks for more actions (`need_actions`).
  4. **Preview** (reads only) → `expect:"one"` clarification, or the confirmation policy → plan card → execute.
  5. Answer: a template when one action ran, otherwise the fast model summarises the results.
- **Why:** direct requests are the common case and need **one** model call. Complex ones need two plus a short summary, while a ReAct loop needs 6–12. Retrieving before triage lets the small model choose among real actions instead of guessing modules.
- **Alternatives:**
  - (a) Triage, then retrieval, then a separate fast-path call. That's an extra model call on every direct request.
  - (b) Always use the strong planner. Simpler, but every request pays strong-model latency and cost.
  - (c) Let the small model plan everything. Cheaper, but weaker on multi-step logic (to be measured as ablation 3, A-19).
- **Cost:** triage prompts carry 8 action schemas (~1.5–2k tokens, uncached), which is cheap on the fast model. A wrong "direct" route is caught by validation and sent on to the planner.

### D-26 Orchestrator review fixes
- **Session state:** the previous user message is stored explicitly (`SessionContext.lastUserMessage`). The first version parsed it back out of the summary text, which was fragile.
- **Clarification options:** show short human-readable fields (name, email, title). They leave out ids, dates and long free text, so the user sees "Ana Stone · ana.stone@x.io", not "con_1 · …".
- **Bug found by a new test:** a `replan` step reached during the read-only preview was recorded as done, so the real run never replanned. Replan steps are now excluded from preview results. There's a regression test, and the planner prompt now says how to answer a replan (keep the done steps).
- **Accepted as is:** a clarification raised during the preview re-runs its (cheap, local) reads after the user answers, instead of persisting the preview results. That keeps `PendingState` simple.

### D-27 No LangChain / LangGraph: libraries for solved problems, our own flow for the part being graded
- **Decision:** no agent framework. We use standard libraries for well-defined problems (the official Anthropic SDK, Zod, MiniSearch, transformers.js), and keep the turn flow and plan executor as our own explicit code (~575 lines including the executor).
- **Why:**
  1. The design's advantage is structural: one planner call plus deterministic execution, versus a model-driven tool loop. LangGraph's common pattern is that loop, which is our *baseline*. Hosting our flow inside LangGraph would add a layer without replacing the plan language or executor.
  2. Latency and cost are graded. An explicit flow keeps every model call visible in the trace (1 for direct requests, 2–3 for complex ones), with no framework-internal calls to account for.
  3. The full flow is tested on a scripted model with no key, in milliseconds.
  4. Minimal code: a large dependency would replace roughly 100 lines of flow logic.
- **Alternatives:**
  - (a) LangGraph for the turn state machine. It brings persistent checkpoints and interrupts, but we don't need durability across restarts.
  - (b) LangChain wrappers for models, tools and retrievers. These are redundant with the official SDK, our typed registry and our retriever.
  - (c) LangGraph's prebuilt ReAct agent as the baseline B0. It would make the baseline undeniably standard, at the cost of a dependency used only for comparison. Rejected: B0 is hand-written (~80 lines) and documented.
- **When we would adopt it:** long-running workflows that must survive restarts, multi-agent handoffs, or a team standard. Noted in the README "scaling" section.

---

## Changes adopted from an outside design review

### D-28 The validator checks field names against declared outputs; plans are capped at 25 steps
- **Problem:** a ref like `$s1.items[*].contactID`, or a filter on a field the rows don't have, resolved to `undefined`. The filter then matched nothing and the turn "succeeded" with 0 results: a quiet wrong answer.
- **Decision:** every action declares a Zod output. The validator derives each step's row fields from it (`plan/shapes.ts`) and carries them through row-preserving operators (filter, exclude, intersect, dedupe, sort, limit), `pick`, `group_count`, `assign_round_robin` (adds `as`) and `forEach` (collects outputs). It then checks ref paths, `$item`/`{{item.x}}` inside forEach, filter `where.field`, and `by`/`fields` on operators. An unknown name fails with `UNKNOWN_FIELD` and the list of real fields, which the existing repair call uses. Open outputs (`z.record`, unions) are not checked. Plans over 25 steps fail with `TOO_MANY_STEPS`.
- **Keeping declared outputs honest:** the smoke test now fails any handler that returns a field its schema doesn't declare. All 500 passed when the check was added.
- **Alternatives:**
  - (a) Check at run time only (a missing field throws). This catches the error after reads have run and maybe after writes; static checking catches it before anything runs, inside the repair loop.
  - (b) Full type compatibility (output type matches input type). Zod already rejects bad inputs at run time, so this adds validator code for little gain.
  - (c) No cap on plan size. Bulk writes already stop at the confirmation card, but a degenerate 200-step plan would still cost a preview; 25 is far above any request in the brief.
- **Cost:** about 120 lines plus 10 tests. Coverage is only as good as the output schemas: 82 actions in 29 modules (leads search among them) still declare `z.record` outputs and are unchecked until D-29.

### D-29 Tighten the 82 open output schemas
- **Decision:** replace `z.record(z.string(), z.unknown())` outputs with the entity's schema plus any derived fields the handler adds (for example leads plus `contactName`, `contactEmail`, `lastInboundAt`). Mechanical; the smoke invariant from D-28 verifies every one.
- **Why:** without it, D-28 is off for the brief's headline entity. It also makes the entity cards the planner sees match what handlers return.
- **Cost:** catalog-only change across 29 module files, done as its own commit.

### D-30 Evidence for "code does set logic better than the model": per-category benchmark breakdown
- **Decision:** the benchmark report breaks task success, cost and latency down by scenario category. B1 vs B0+ on the `conditional`, `multi_step` and `overlap` categories is the direct evidence for the central claim. No separate "LLM-does-the-filtering" mode: B0+ already is that, with the same models, retriever and handlers.
- **Alternatives:** a sixth ablation where the planner returns ids it picked by reading raw rows. It isolates the claim more cleanly, but it is a new execution mode built only for measurement.
- **Cost:** report code only (the eval runner).

### D-31 A "retry the ones that failed" follow-up scenario in the test set
- **Decision:** add a test scenario where a bulk write partly fails (a deactivated owner) and the follow-up asks to retry the failed items. Assertions: only the failed items are written on the retry, and there are no duplicates. This exercises executed-plan deltas plus idempotency keys, which no dev scenario covers end to end.
- **Not adopted from the same review:**
  - Explicit `dependsOn` on every step (D-24 derives them from refs, so they can't disagree).
  - Typed reference objects instead of `$s1.items[*].id` strings (several times more planner output tokens, same strictness).
  - A separate module-discovery step (D-02).
  - SQL storage (D-04).
  - "Running" and "cancelled" follow-up states (execution takes milliseconds; cancel is covered by A-04's scenarios).
  - A plan-level "verify" step (the ledger and evals already verify).

## Before the first live run

### D-32 Grounding check on model-written answers
- **Decision:** after the fast model writes the final answer, every number in it must appear in the request or in the RESULTS text the model was given (counts, previews, error messages). Amounts may appear in major units of a minor-unit value (125000 → 1,250). Ids (`INV-1035`, `led_0016`), ISO and written dates and clock times are ignored. If any number is ungrounded, the answer is replaced by a plain report built from the step results (`label: done (n)`, failures with their error message). Single-action answers were already templates.
- **Why:** the brief grades correctness of what the user is told. A wrong count in a fluent sentence is worse than a plain one; this is the last place the model could invent a fact (DESIGN §1 step 7 promised it).
- **Alternatives:**
  - (a) Ask the model to fix the answer. That's another call on the hot path for a rare event.
  - (b) Always use templates. Deterministic, but multi-step answers read badly.
  - (c) Check names as well as numbers. Names are much harder to match reliably (formatting, partial names); numbers are where the risk is.
- **Cost:** about 25 lines. False alarms only make the answer plainer, never wrong. Numbers written as words ("two") aren't checked.

### D-33 Model requests follow the current API: no sampling parameters, no forced tool use, thinking off by default
- **Found before any live call (from the eval agent's review, then checked against Anthropic's docs):**
  - Current models return 400 for `temperature`, `top_p` or `top_k`, even at default values (Sonnet 5.5, Haiku 5.5, and every model from API version 2026-10-21).
  - Sonnet 5.5 returns 400 for forced tool use (`tool_choice` "tool" or "any") on every request. Our planner used a forced `respond` tool for structured output.
  - Both models think adaptively by default. That adds latency to calls that only need to emit JSON.
  - Every live planner call would have failed. Scripted and replay tests couldn't show it.
- **Decision:**
  1. Send no sampling parameters.
  2. Ask for the JSON object in the system prompt (schema appended; it is static, so it stays inside the cached prefix) and parse it from the text reply. The existing Zod parse, validator and one repair call handle a malformed reply.
  3. Turn up-front thinking off by default: Haiku 5.5 `{type:"disabled"}`, Sonnet 5.5 `{type:"between_tools"}` (with no tools in the request, that means no thinking). Models that can't turn it off keep their default. `LLM_THINKING=adaptive` restores the model default and is an ablation candidate (quality vs latency).
  4. The B0 baselines use the same thinking setting, so the latency comparison is fair.
- **Alternatives:**
  - (a) Structured outputs (`output_config.format`). This is the documented way to get guaranteed JSON, but it requires `additionalProperties: false` on every object, and plan `args` are open by design (each action has its own arguments). Usable for triage only if its plan is dropped, so not now.
  - (b) Strict tools with `tool_choice: auto` and an instruction to call them. Same schema restriction, and the model may answer in text anyway.
  - (c) Keep forced tools on Haiku (it still accepts them) and use text JSON only for Sonnet. Two code paths for one job.
- **Cost:** JSON is no longer guaranteed by the API, only requested. A-17's "temperature 0" is no longer possible, so repeat runs vary more; 3 runs per scenario covers that.

### D-34 Two execution bugs found in review: replan ordering and reused approvals
- **Replan ran too early.** A `replan` step names the steps it waits for as plain ids (`after: ["s2"]`), but dependencies were only taken from `$refs`. So a replan meant to follow writes ran in the first wave: during the read-only preview (re-planning before the user had confirmed anything) and, in a real run, before the writes it was meant to inspect. **Fix:** the validator treats `after` like `dependsOn` (dependency, ordering and `FORWARD_REF` check).
- **An approval could be used twice.** If a confirmed run stopped early (a replan the planner couldn't complete, an invalid revised plan, an exception), the confirmation stayed pending. A second "yes" re-ran the plan with a new turn id, so new idempotency keys, and wrote everything again (the test reproduced 5 → 10 tasks). **Fix:** the pending confirmation is cleared when it is used, before execution starts. A replan that needs its own confirmation sets a new one.
- Both have regression tests (validator waves; agent "approval is used once").

## After the first live dev run (18/30)

### D-35 The fast path covers "look up, then act" (up to 3 steps)
- **Found:** triage sent 26 of 33 requests to the planner. Direct requests averaged 2.9 model calls and a 3.8 s first response instead of 1 call. Most real direct requests name a record that must be found first ("move Cordell's call", "cancel Loren's tasks"), and the old rule counted any lookup as complex. The recordings also showed triage already writing correct lookup-then-act plans, which the planner then wrote again.
- **Decision:** the fast path runs a triage plan of up to 3 action steps when every step before the last is a read that finds exactly one record (`expect: "one"`), the last step has no `forEach`, there are no operators, and the plan validates. Anything else, or an invalid plan, goes to the planner as before. Such a plan's answer is the template for its final action (no summary call).
- **Why this shape:** a single-record lookup can only resolve to one record or stop with a clarify question, so the plan can't silently act on the wrong set. Lists, filters, exclusions and bulk writes stay with the stronger planner.
- **Alternatives:**
  - (a) Keep one-step only. This is safe, but costs 2 extra calls and about 2 s on most direct requests.
  - (b) Trust any valid triage plan. Haiku would then own exclusions and conditions, which is the planner's job.
  - (c) Always skip triage and plan directly. That loses the cheap routes (unsupported, smalltalk, confirm replies).
- **Measured by:** the next dev run, plus the existing `fastpath-off` and `strong-triage` ablations.

### D-36 "Available" and "least loaded" point to the team-workload action (catalog metadata)
- **Found:** for "available sales reps" and "least loaded person", the planner listed active users (M48.A03) or counted tickets with `group_count`. So an overloaded rep (usr_0004, 18 open tasks) got work. A-09 defines available as active and under capacity, which only Get team workload (M49.A09) knows, but its description said what it returns, not what it is for.
- **Decision:** M49.A09's description now starts with its purpose (choosing people before assigning work; sort by openTasks for the least loaded), plus three synonyms naming that concept. M48.A03 says it shows who exists, not who has capacity, and points to M49.A09.
- **Why here:** knowledge about modules belongs in the catalog (CLAUDE.md rule 3). There is no prompt rule or code branch. The words describe what the action does (it has an `available` field), and the test set was not consulted.
- **Check:** retrieval recall on the dev set is unchanged (k=20 95.7%, k=8 89.4%).

### D-37 Free-text search matches words in any order
- **Found:** "contract review" found nothing, although the task is titled "Review contract for Katelyn Mraz". Search required the exact phrase, but people (and the planner) rarely phrase a lookup the way a record is titled.
- **Decision:** one shared matcher, `matchesText`: every word of the query appears somewhere in the record's text fields, in any order, ignoring case. The search factory (used by most search actions) and the custom lead search use it. A phrase that matched before still matches.
- **Alternatives:**
  - (a) Fuzzy or BM25 ranking inside each search. Overkill for record lookups, and results stop being exact filters.
  - (b) Ask the planner to copy titles exactly. It doesn't know them before searching.
- **Cost:** broader matches can return more rows; lookups marked `expect: "one"` then ask which one, rather than guessing. All 124 scenarios still verify.

### D-38 Symbolic dates can carry a time of day; malformed ones are rejected
- **Found:** "move the call to tomorrow at 3pm" had no way to be written. The planner wrote `@tomorrow 15:00 Asia/Kolkata`. The validator only checked date strings without spaces, so this went to the handler as text and the call never moved: a quiet wrong result.
- **Decision:**
  - `@<day> HH:MM` gives a 24-hour local time in the business zone, after any calendar-day expression (`@today`, `@tomorrow`, `@today+7d`, `@nextWeek.start` and so on; not `@now`-based ones or period ends). The offset is looked up for that instant, so it is DST-correct.
  - The validator rejects any string that starts with a date word and doesn't parse (`BAD_DATE`, with the grammar in the message, which feeds the repair call). Other text starting with "@" (e.g. "@acme thanks") is left alone.
  - The prompt shows the form.
- **Alternatives:**
  - (a) Let the model write absolute timestamps. That breaks reproducibility with the frozen clock (A-08) and is where models make zone mistakes.
  - (b) `@today+39h`-style arithmetic. Unreadable, and wrong across DST.

### D-39 Three planner-prompt rules from the dev run
- **People can be team members.** "Loren's overdue tasks" was looked up among contacts; Loren is a user. Rule: work someone owns or is assigned → look them up among users; a customer → contacts; if either could fit, both.
- **Clarify about the name.** For "email Sarah the invoice", the plan looked up "Sarah" without `expect: "one"`, so the question that came back was about three invoices instead of three Sarahs. Rule: `expect: "one"` goes on the first lookup of the named record.
- **After execution, change rather than redo.** "Only Facebook leads, due tomorrow" after the tasks were created produced a fresh plan that cancelled and re-created tasks and reassigned leads again. Rule: start from `$last.<step>.created/updated`; cancel what no longer fits, update fields in place, never create again, and repeat no other write unasked.
- **Why prompt rules:** these are about how to plan in general, not about any module (catalog) or any phrasing. They're worded without the scenarios' words. Judged by the dev rerun; no unit test can check model behaviour.

### D-40 Previews keep one level of nesting; read answers are summarised, write answers templated
- **Found:** "Run the Leads by Source report" returned a correct breakdown (Facebook 10, organic 5, …), but the preview kept only top-level primitives, so the summary model saw `count: 33` alone and reported no breakdown. Template answers ("Run report: done.") also hid the content of reads.
- **Decision:**
  1. A preview row keeps one level of nesting. A nested object keeps its primitive fields; a nested array keeps its first 3 items the same way, plus `<key>Total` when it's longer. Deeper values are dropped, so CLAUDE.md rule 4 (≤3 rows, no raw records) holds at every level.
  2. Template answers are used only when the final action is a write. A read gets the fast-model summary, grounded as in D-32.
- **Cost:** direct reads take 2 calls instead of 1 (about $0.001 and 1 s more). Time to first useful response is unchanged, because the plan card comes first.
- **Alternatives:** a report-specific renderer. Rejected, because the core never names a module (rule 3), and other aggregate results (workload, funnel metrics, rating summaries) have the same shape.

### D-41 "Issue invoice" and "Send invoice reminder" say when to use the other
- **Found:** "Send a payment reminder for INV-1098" planned Issue invoice (M28.A07). Its synonym "send the invoice" pulled it in, and neither description said where its job ends.
- **Decision:** M28.A07 is for drafts only and points to M28.A08 for reminders about issued invoices. Its synonym is now "send the draft invoice"; M28.A08 gains "payment reminder". Catalog metadata only (rule 3). Recall unchanged.

### D-42 The grounding check accepts sums and differences of source numbers
- **Found:** "5 members; the remaining 2 aren't in the preview" was replaced by the plain report, because 2 (5 − 3) appears in no result.
- **Decision:** a number is grounded if it is in the request or results, a minor-unit amount in major units, or the sum or difference of two numbers from those, using the first 200 distinct ones.
- **Trade-off:** a made-up number that happens to equal a sum or difference passes. A wrong count still rarely equals one exactly, and the alternative was discarding correct answers.

## After live dev run 2 (20/30)

### D-43 Wrong-entity ids are caught before any write, and the fast path falls back to the planner
- **Found:** six run-2 failures were fast-path plans from the fast model. Three of them passed an id of the wrong kind: a contact's id to "reschedule appointment" (twice), and an invoice *number* ("INV-1035") as an invoice id. They failed at run time, so the turn failed instead of recovering.
- **Convention:** an action's `entity` is the kind of record its `id` argument names. A check over all 343 actions that take an `id` found 5 labelled after something else (e.g. Send invoice reminder labelled with the email it writes); they were relabelled. A registry test now keeps it true.
- **Decision:** every entity's ids share a prefix (`con_`, `apt_`, `inv_`), read from its entity card's sample row, so the core names no entity.
  - A **literal** `id` with another prefix fails validation (`WRONG_ID`).
  - An `id` taken **from an earlier step** is checked in the read-only preview, once the reads have run and the real ids are known. A mismatch returns `invalid` before any write.
  - On the fast path, either failure sends the request to the planner instead of failing the turn.
- **Why ids, not labels:** 3 actions return rows of another entity than their label (contact timeline, smart-list preview, quote → invoice), so a check based on labels would reject valid plans. The real ids can't be wrong.
- **Tests:** real-catalog tests replay both run-2 failures (literal invoice number; contact id → reschedule, re-planned, correct appointment moved).

### D-44 Assigning work brings the team-workload action into retrieval
- **Found:** complex-01, multistep-02 and conditional-02 failed in all four live runs. The planner never saw Get team workload (M49.A09) as a candidate for "available reps" or "least loaded", so it used List users and gave work to an overloaded rep. For the handover it also lacked Search tasks. D-36's description fix couldn't help an action that wasn't retrieved. Recall didn't flag it, because those scenarios accepted any one of [workload, list users], and list users counted as a hit.
- **Decision:**
  - The 8 actions that give work to a person (contact, account, lead, deal, task, conversation and ticket owner; appointment host) now list M49.A09 in `needs`, so needs expansion brings it whenever one of them is retrieved. Assign task owner also needs Search tasks.
  - Search tasks gains three general synonyms for asking after someone's tasks.
  - complex-01 and multistep-02 now require M49.A09 (A-09 defines "available" by capacity), so recall measures it.
- **Not done:** no paraphrases added after reading the dev prompts. The paraphrases' value as evidence is that their author never saw an eval prompt.
- **Check:** the three requests now retrieve the workload action (ranks 27–34 of 30–36 candidates) and Search tasks (rank 14). Dev recall stays at 95.7% at k=20 under the stricter expectations.

### D-45 Needs expansion goes two levels deep
- **Found (run 4):** with team workload now retrieved (D-44), the planner asked "which team?" twice instead of looking the team up. Workload needs a team id, and its own need (Find team, M49.A03) was never added: expansion ran over a snapshot of the list, so needs that were just added were never themselves expanded.
- **Decision:** expand twice. The first level keeps its cap (6), and the second level (needs of needs) has its own cap (3), so it can't crowd out the first.
- **Check:** the two requests now retrieve both actions. Dev recall is unchanged (95.7% at k=20); a unit test covers the chain and the second cap.

### D-46 Triage states whether the request changes something; the fast path checks the plan against it
- **Found:** three fast-path plans (overlap-02 in run 2; ambiguous-02 and ambiguous-03 in run 4) contained only the lookup for a change request. The agent answered "I found the task" and changed nothing.
- **Decision:** triage also returns `changes` (true for create, change, send, cancel or delete; false for find, show, count or report). The fast path runs a plan only if it has a write exactly when `changes` is true; otherwise the planner takes it. If the field is missing, nothing is checked.
- **Why:** the shape check can't tell "find Hollis" (a read) from "cancel Hollis's task" (lookup with the action dropped). A one-word statement of intent can, and it costs a few output tokens. The model judges the request's meaning; code compares that with the plan.

### D-47 The validator rejects a step that leaves out a required argument
- **Found (live HTTP check):** a fast-path plan called an appointment action with no arguments at all. The validator checked for unknown arguments but not missing ones, so it ran and failed in the handler.
- **Decision:** every argument the action's input schema requires must be present, as a literal or a reference (`MISSING_ARG`). Optional ones and ones with defaults may be left out. A fast-path plan that fails goes to the planner; a planner plan gets the existing repair call.
- **Check:** across the 234 distinct plans the real model wrote in the five live runs, 8 are newly rejected, and all 8 are genuine (e.g. three "create opportunity" calls with no arguments, the overlap-04 look-alike failure). No correct plan was rejected.

### D-48 A reference that resolves to nothing leaves the argument unset
- **Found (failure-02, runs 4–5):** a plan set each task's owner to its lead's owner (`$item.ownerId`). Three of the 8 leads have no owner, so `null` was passed, and "create task" rejected those three. The intent was "use the lead's owner if there is one".
- **Decision:** when resolving arguments, a key whose value is a reference that resolves to `null` or `undefined` is dropped, so the argument is simply not given. Required arguments then fail clearly, and optional ones take their default. A literal `null` written in the plan is kept, because it can mean "clear this field".

### D-49 The eval report says what each scenario asked, and where a failing run failed
- **Asked for:** reading the report alone should show what a scenario tests and where it fails.
- **Decision:**
  - A **Scenarios** table lists every scenario: its request, category, ✓/✗ per run, the path taken (fast or planner), model calls and time.
  - Each **failure** shows the request, what the scenario checks (the first sentence of its notes), and each failed item: which turn and expectation, or which end-state check.
  - Assertion results read as sentences ("tasks where id = tsk_0055, status = done: expected exactly 1, found 0") instead of raw JSON.
- **Not done:** per-run trace files (not wanted). The eval runner changed; the agent didn't, so the freeze at `81e3d86` holds.

### D-50 Benchmark recordings are kept per scenario-run
- **Found:** replaying dev run 6 gave 24 of 30, where the live run gave 25. complex-01 and turn 1 of followup-01 send the identical request, the live model answered them differently, and one shared cassette can only hold one answer.
- **Decision:** `pnpm eval … --cassettes <dir>` keeps every scenario-run's recordings in its own folder (`<dir>/<set>/<system>/<llm|tools>/<scenario>#<run>`). Replay with the same flag then reproduces each run exactly. The benchmark uses it; without the flag, nothing changes.
- **Also:** A-17 now runs B0 and B0+ once on all 104 test scenarios (your call), with extra repeats on a subset only if the budget allows.

### D-51 Fixes from the first test-set run (the agent is no longer frozen at `81e3d86`)
- **Found:** our agent scored 73.1% on the 104 held-out scenarios × 3 runs. Replaying the recordings of all 39 scenarios that failed at least once showed 30 agent bugs with general causes, 6 scenario problems and 3 model judgement calls.
- **Decision:** fix the general causes, each as its own commit [TF-x]. None of them adds prompt-specific logic and none changes prompt text:
  - **A** a date-time with no time zone ("2027-01-05 10:00") is read in the business time zone instead of failing validation;
  - **B** after a replan, a step's earlier result is reused only if the step is identical (a replan marker's id no longer hides the real write that replaced it);
  - **C** text search goes in tiers: exact name, whole words, substrings, then all words but one (3+ word queries only). "Liz Martinez" no longer matches Elizabeth; hyphens and possessives match;
  - **D** a list ref inside an array literal is spread, not nested;
  - **E** placeholder or malformed ids in any id argument are WRONG_ID, and `$…` strings that aren't refs are BAD_REF, so the fast path falls back to the planner;
  - **F** of several JSON objects in one reply, the last one that parses is used;
  - **G** `$last.<step>.created[N]` is accepted, and a plan the preview rejects gets the existing repair round;
  - **H** triage's "unsupported" goes to the planner when triage itself names platform modules;
  - **I** multi-part requests are retrieved clause by clause (k ≥ 20 only; recall test@20 95.3% → 95.9%, dev unchanged; retrieval p50 ~15 → ~50 ms), and "show the report" maps to Run report;
  - **J** a transition to the state a record is already in is unchanged, not failed (like D-15's CONFLICT);
  - **K** exclude and intersect take a literal list of values;
  - **L** (found while fixing B) a resumed `if` step now still skips the branch it did not take; before, a confirmed plan ran both branches' writes.
- **Scenarios fixed** (approved): direct-15 (two one-time prices, so it was ambiguous), multistep-04, followup-09 and indirect-05 (impossible: no action lists event registrations or finds community posts). Aman's call on the two debatable ones: direct-27 now allows "Add team member" when it changes nothing (the team's members must stay the same), and failure-05 now expects the note to be skipped, because it depends on the email that failed (a note saying "we told her" would be false).
- **Rejected:** closest-match search for two-word queries. "Jane Doe" with no such contact would land on a lone "Jane Smith", a write to the wrong person; asking is better.
- **Trade-offs:** a step rewritten by a replan after its write ran gets a new idempotency key, so a reworded create could run twice; any whole-string local date-time is converted, even in a text field.
- **Reporting:** the test set has now shaped the agent, so 73.1% stays the headline held-out score of the frozen agent, and the re-run after these fixes is reported separately as "after fixing failures found on the test set".

### D-52 Correctness fixes from the code review (P1/P2) and eval infrastructure
- **Found by review, not by the eval** (each scenario gets a fresh store, so cross-session bugs never show):
  - **P1-1** idempotency keys were `turn:step`, so two chat sessions on the server's shared store collided: session B's create returned session A's record as a success. Keys now carry the session id.
  - **P1-2** change recording sliced a shared audit log, so concurrent sessions could record each other's writes. Writes on a store now go through one queue; reads stay parallel.
  - **P1-6** counts used the page length (25–200) and ignored `total`, so a bulk write applied to the first page only, with the confirmation card showing that page. Lists that a write, operator or another step consumes are now paged through, up to 5,000 rows; counts show the total, and a capped list is marked incomplete. An explicit `limit` below the maximum still means "the first N".
- **Agent quality:**
  - **P1-3** follow-ups see each step's outcome: ids found, items done and failed, error codes (ids only, max 10 listed).
  - **P1-4** a declined plan stays visible for one turn with the ids its reads found.
  - **P1-5** references to fields an action doesn't output are rejected (nested too); loose schemas are not flagged. Re-validating the 551 recorded plans found no false rejections.
  - **P2-2** a general date-boundary rule in the planner prompt ("past" = before the start of today, "before <day>" excludes that day), and the weekday on the NOW line.
- **Eval infrastructure:**
  - a `timeout_after_commit` fault mode (write succeeds, then a retryable timeout);
  - `eval:verify` checks that every oracle id's entity is findable by a read action (it would have caught the three impossible scenarios);
  - failed runs are labelled entity / action / params / behaviour / state / crash;
  - scenarios take `tags`, reported by tag.
- **types.ts additions** (approved for these fixes, all optional): `ResultHandle.total` and `truncated`, `StepOutcome`, `SessionContext.lastOutcomes` and `declined`.
- **Not done:** bulk actions that take an id array in one call still count as 1 record on the confirmation card.

### D-53 Latency and cost switches, clarification options, requirement gaps, rebuilt suite
- **Measured first:** on test run 1's 849 calls, the Sonnet planner is 97% of cost; its uncached input (~10,100 tokens, mostly candidate action schemas) is ~80% of all spend. The planner path sets latency.
- **No-change fixes (on):** the report breaks latency down by stage and cost by purpose; the embedder is warmed before the server listens (0.47 s); identical embedding calls are cached (0 differences over 624 searches).
- **Switches (off by default, compared on the dev set before any becomes the default):** `small-prompt` (15 candidates, compact argument notation; planner prompt −31%, test recall 95.2 → 93.9%); `lean-plan` (no model-written labels; output −21%); `read-templates` (templated answers when the planner says the user wants a count or a list). With all off, prompts are byte-identical, enforced by a test.
- **Rejected:** retrieving once (retrieval is ~1% of planner-path time, and fixes H and I rely on the second search); more caching (the uncached part differs per request); a cheaper planner (the fast path already gives Haiku 39% of requests). **Deferred:** plan streaming.
- **Clarification options:** built from all candidates (up to 8 in the UI, 3 in prompts), from each entity's display fields, adding other fields only where two options would read the same; clearer questions for 0 and >8 matches.
- **Requirement gaps closed:** R-42 action recall, forbidden-action rate and parameter accuracy in the report; R-55 `--traces` writes one JSONL per scenario-run (ids, counts, codes, no record data); R-12 a test registers module 51 and runs it on the unchanged agent. Friction it showed: `createRuntime` takes no module list, a new entity needs a store change, and `defineModule` requires exactly 10 actions.
- **Test suite rebuilt to 105** (Aman reviewed): 8 repetitive direct scenarios retired, 5 replaced (quote to cash, onboarding across 7 modules, churn save, a two-module condition, a 4-turn conversation), 6 failure and 3 indirect added; `unseen` tags on the 14 new ones, `safety` tags on 24. The agent has been fixed against the old 104, so the 14 unseen scenarios are reported on their own.

### D-54 The compact planner prompt becomes the default
- **Evidence (dev set, 30 scenarios × 1 run each):**
  - all switches off: 25/30, $0.0200 per request;
  - `small-prompt`: 25/30, $0.0143 per request (−29%); input 13,341 → 10,413 tokens per request; direct first response 2.6 → 1.9 s p50 and 8.0 → 4.2 s p95;
  - complex end-to-end p95 9.2 → 10.5 s — one request (conditional-02, failing in both), since a run has only 8 complex requests and p95 is its slowest; p50 6.8 → 6.5 s.
- **Decision:** `createRuntime` applies `DEFAULT_AGENT_CONFIG = { smallPrompt: true }` under any explicit config. The `full-prompt` ablation restores the old prompt for comparison.
- **Not adopted:**
  - `lean-plan`: output did not shrink (595 → 616 tokens per request), and code-built labels broke dev-direct-02 in both runs that used it (the reply showed `inv_0035` instead of INV-1035).
  - `read-templates`: it almost never applied (14 summary calls against 12 with it off), so it saved nothing.
  - Both stay in the code behind their switches, off.

### D-55 Fixes from the v2 diagnosis
Every change is general (no wording-specific logic). It is reported as v3, next to v2, never in its place.
- **Found:** I diagnosed all 28 v2 test scenarios that failed at least once, from recordings, traces and error messages.
  - Multi-step lost to B0+ (68% vs 79%) mainly because the needed action was not among the planner's candidates.
  - Searching each part of the request on its own puts that action in the top 4, but clause search only ran at k ≥ 20, so `small-prompt`'s k = 15 had switched it off.
  - Going back to k = 20 would have recovered only 2 of 10 such misses.
  - On the 91 scenarios shared with v1, v2 scored 86% against 70% (multi-step 81% against 75%).
- **F1:** 33 of 42 repair rounds were the planner writing `$sN.created[0]` (borrowed from `$last`) on a write step in the same plan. These refs are now rewritten before validation: `created` / `created[N]` → the record's id (ids on a forEach step), a field after it → that field. A prompt line states the rule.
- **F2:** up to 2 `need_actions` rounds, 15 candidates each. When actions are still missing, the reply is an honest "I can't find an action for …" or a question, never "couldn't build a valid plan".
- **F3:** `clauseMinK` 20 → 12, so the planner (k = 15) gets clause retrieval and triage (k = 8) does not. Test recall@15: 88.2% → 89.3%; dev unchanged.
- **F4:** search retries without the words that name the entity itself (taken from the action and entity names), and a 3+ letter word may match the start of a word ("Dec" → "December"), below the whole-word tiers.
- **F5:** the eval compares date-times as instants. This fixes a false failure: `…10:00:00.000+05:30` against `…10:00:00+05:30`.
- **F6:** the diagnosis was wrong. The catalog already rejected an email without "@"; triage had silently inserted the "@". New prompt rule: user values go into arguments exactly as written, and the agent asks instead of correcting them.
- **Scenarios:** test-direct-22 was impossible, since no action finds a community by name; it now asks for the id first. `eval:verify`'s discoverability check now requires a search or list action that works without the record's id; get-by-id no longer counts.

### D-56 Why multi-step plans missed actions, measured offline
- **Method:** the 9 failing v2 runs whose plan lacked a needed action, searched again with each run's own query and triage hints, at the planner's settings.

| Setting | Needed action among the candidates |
|---|---|
| v2 / D-55 (k = 15, clause search on, hints applied in clauses too) | 1 of 9 |
| without triage's module hints inside clause rankings | 5 of 9 |
| … and k = 25 | **8 of 9** |
| k = 20 (the pre-`small-prompt` size) | 1 of 9 |

- **Cause:**
  - triage's `moduleHints` often omit the module of one part ("a note on each contact" with hints M28, M47, M06, M01);
  - the hint boost also applied inside each clause's ranking, so that part's action lost even its own clause;
  - with 8–12 clauses (user text plus triage's search query), 15 slots are too few.
- **Fix:**
  - clauses are ranked on their own words only (hints still boost the whole-query ranking);
  - the planner gets `MULTI_PART_K = 25` candidates when the query has ≥ 4 clauses; single-part requests keep 15;
  - the compact cards keep the extra ~10 candidates to roughly +1.2k input tokens, on multi-part requests only.
- **Still missed:** indirect-08 ("that offer is still up" → Unpublish landing page), a wording gap no ranking setting closes.

### D-57 Choosing people for work, and standing routines
- **Evidence:** 4 of the 5 dev failures have failed in every dev run since the first one: multistep-02, complex-01, followup-01 and conditional-02. All four choose who gets work. The recordings show Get team workload was among the planner's candidates every time, with its full card (fields and "use it to choose people"). So it isn't a search or prompt-size problem.
- **Cause:**
  - the workload action needed a `teamId`, so using it meant a List teams step first. The planner took the one-step shortcut (List users by role), which has no availability data;
  - when it did use the workload (conditional-02), it took the first item of an unsorted list as "least loaded".
- **Fix:**
  - Get team workload: `teamId` is optional (all users without it), there's an optional `role` filter, and items come least loaded first;
  - one planner rule: to choose people, keep only the available ones and spread by or sort on their load; never take an unsorted list's first item as the best.
- **Standing routines (dev-indirect-01, passed 5 of 9 dev runs):** triage called "help me stay on top of new leads" unsupported. One triage line and one planner rule say that something meant to keep happening is an automation: create it as a draft, never enable it unless asked. Create workflow gets matching synonyms. The wording is general; no scenario phrase is used.
- **After the first dev run (27/30):** conditional-02 used the workload correctly but spread the tickets across all available agents, though the user asked for "the least loaded" one. It also searched status `open` only, missing a `pending` ticket. Two more general fixes:
  - the rule now says one person asked for gets all the work; spread only when asked to spread;
  - Search tickets says what each status means, and that an "open" ticket in everyday speech is any unresolved one.
- **Alternatives rejected:**
  - only rewording the workload card: it already said everything;
  - a B0+ run on these scenarios: the recordings answered the question for free.

### D-58 Test set version 2: who a message went to
- **Why:** 10 test scenarios send something (email, SMS, payment), and they only counted outbox entries. A message to the wrong contact still passed. An outside review of the suite raised this; its other points were already handled or rested on an older version (TF-S).
- **Change:**
  - each of the 10 now also asserts the outbox entry's recipient, or the record it is about (invoice, report, payment), with the existing collection assertion: `collection: outbox` with `payload.*` fields. No new assertion type was needed;
  - `eval:verify` also checks that a scenario's `modules` lists the module of every oracle action, because module coverage is counted from that list. No scenario needed changing.
- **Effect on results:** checks only got stricter; no expectation was loosened. Because the test set changed, every v3 result is from a run on test-set v2, and v1/v2 results are reported as they were.
- **Rejected:**
  - a precondition block: hand checks of the doubted scenarios (conditional-03's qualifying set, direct-15's two prices) found the oracles right;
  - moving multistep-10 to direct: it needs two lookups before its one write, and changing a frozen category would shift category scores. The report notes it instead.
- **Range ends (second dev run, 27/30):** complex-01 and followup-01 ended "last week" with `@thisWeek.start`. Range-end arguments include their value (all 27 in the catalog use `lte`), so that took in Monday 00:00 as well. One prompt line: a range-end argument ends a period at its own `.end`. multistep-02 added a deactivation the user never asked for; it's left as a genuine miss, with no rule for one scenario.
- **Replan after an untaken branch (third dev run, 28/30):** dev-conditional-03 planned "create the tag only if missing", then a `replan` after that create step. The tag existed, so the create was skipped as an untaken branch, and the executor skipped the replan with it: the contacts were never tagged. A replan's `after` only orders it, so the executor now treats an untaken branch as settled for a replan. Action steps still skip when they depend on an untaken branch, because they would need its data. There's a test that fails on the old code.
- **Grounding false alarm (dev-direct-07, failed 4 of 14 dev runs):** the read summary "33 leads between Dec 5 and Dec 17, 2026" was correct, but the grounding check counted the year 2026 as a number, since results spell dates `2026-12-17…`. The answer fell back to the plain report, which has no total. Dates in words now take their year with them ("Dec 17, 2026", "21 December 2026", "January 2027"). Only 19xx/20xx counts as a year, so other 4-digit numbers are still checked. Replaying the recorded summary: rejected for [2026] before, accepted after.

### D-59 Long requests: every write gets its lookups, and each part is embedded alone
- **Evidence:** a 12-module request outside the suite (Robert Taylor: convert a lead, quote, book a demo, tag, note, assign a task) got a wrong clarify ("I can't look up the price or the calendar"). Retrieval left out 4 of the 10 actions it needed: Search products, List calendars, Apply tag, Get team workload.
- **Causes, measured offline** (`packages/eval` recall over all 131 dev and test turns, at the agent's own k):
  - the lookup expansion had one shared cap of 6, used up by the first few selected actions;
  - the near-duplicate cap (half of k) ran out before the later parts' look-alikes;
  - parts were embedded in one batch, and the quantised model's vectors shift with their batch (cosine about 0.995). That was enough to swap "Apply tag" and "Rename tag" for "tag him Hot Lead".
- **Change, planner-size lists only** (k ≥ clauseMinK); triage's list of 8 is unchanged:
  - every selected **write** gets all of its declared lookups, outside the cap; reads stay capped;
  - the near-duplicate cap is 0.75 of k (`plannerOverlapCapFraction`); triage keeps 0.5;
  - each query text is embedded in a call of its own;
  - "Apply tag to record" gets synonyms for "tag him/them".
- **Result:**

| | Before | After |
|---|---|---|
| Recall, all turns | 91.3% | 93.6% |
| Recall, multi-part turns | 90.0% | 94.3% |
| Multi-part turns fully covered | 81.0% | 85.7% |
| Robert Taylor | 7/10 | 10/10 |
| Mean candidates on multi-part turns | 41.5 | 52.4 |
| Retrieval p95 | 53 ms | 42 ms |

- **Rejected:** a third guaranteed slot per part. It lowered recall (87.1% on multi-part turns), because it pushed out good whole-query matches.
- **Tests changed:** two existing tests counted embedding calls (one batch of clauses). Their intent is kept (split at the planner's size only; the cache gives identical results); only the expected call counts change, to one call per clause.
- **The planner, after retrieval (same request):**
  - the planner had `need_actions` but asked the user instead, so the prompt now says the listed actions are a search result: a missing lookup or action means `need_actions` first, never a question or "do it by hand";
  - when the planner ends a turn with a question, its candidates are kept for the answer's turn and merged with that turn's search. A short reply searched alone ("use the default price") had lost Create appointment. They're kept in the agent, keyed by session, so `types.ts` is unchanged. The test fails without the merge.
- **Fast-path fallbacks (latency):** 55 of the 146 direct-routed requests in the v3 run (38%) fell back to the planner, adding 3–4 s each. The most common cause (16 of the rejected plans) was triage writing `$s1.id` for the one record an `expect: "one"` lookup found, whose result is a list (`$s1.items[0].id`). `normalizeRecordRefs` now rewrites a field ref on an expect-one read to that record's field, when the field is a record field, not the list's own (items, total). Replaying the 146 recorded triage plans: valid 113 → 129, and this error disappears.
- **Rejected for latency:** dropping `searchQuery`/`moduleHints` from triage's direct replies. It's 22% of their output (about 0.25 s), but the planner fallbacks above search with `searchQuery`, so it would cost accuracy on more than a third of direct requests.
- **Brief cards past the top 15 (latency):** candidates past position 15 (mostly lookups and look-alikes) get a brief card: no description and no argument notes, but "use when" (which tells look-alikes apart) and every argument, type and allowed value are kept. A test on the real catalog checks that. On the Robert Taylor list of 49 candidates, card text drops 33%, about 1.8k tokens. That offsets the lookups the uncapped expansion adds.
- **Singular references (quality and latency):** "turn roger kemmers accepted quote into an invoice", tried live: Roger has two accepted quotes, and the plan converted both, with no question. The existing `expect: "one"` rule now also covers a record spoken of in the singular ("his accepted quote"), and says never to act on all matches unless the user means all. That keeps such requests on the fast path (code asks which one), about 1.5 s instead of the 9.5 s seen live.
- **Server start-up (found while testing the UI):**
  - `pnpm dev` didn't read `.env`, so the server started with no key and every request failed. `main.ts` now loads the repo root's `.env` (Node's `util.parseEnv`, no new dependency), without overriding variables set in the shell, and warns at start-up when no key or token is found (not in replay mode).
  - `GET /` and `GET /api` returned a bare 404 on the API port; they now answer with a pointer to the chat UI on 5173 and the endpoint list.
  - `/api/health` is unchanged, so its exact-shape test stands.
- **Stages by name (first dev run of D-59):** dev-complex-02 failed because the planner needed the Proposal stage's id. A read shows the model only the first 3 rows of a list (rule 4), so the pipeline's stage list ended at Qualified, the 3rd of 5. It asked for more actions five times and never planned the conversion, note or task ($0.17). People name stages, so the actions that take a stage of a known pipeline (Create opportunity, Move opportunity to stage, Convert lead) now accept its name as well as its id, resolved within the pipeline (`findStage`, case-insensitive). An unknown name is refused with the pipeline's stage names.
- **Capability questions (found in UI testing):** "list all actions" and "list your modules" got a random handful ("smart lists, membership plans, campaigns…"), because triage answered from its 8 retrieved candidates. Triage's instructions now end with a directory of every module (name and one-line description, built from the registry, so the core names none; about 730 tokens, cached with the instructions). Capability questions are answered from it: every module, grouped by area, with an offer to show one module's actions. The lean-plan test that pinned triage's instructions exactly now checks that they're unchanged up to the directory.
- **A named record from an unfiltered list (second dev run of D-59):** dev-complex-02 then passed every check but one. It listed all calendars and booked the demo on the first one (Discovery Call), not "Product Demo". The expect-one rule now names calendars, products, pipelines and tags as records named by name (pass the name to the lookup's filter), and the first-item rule covers "the one the user named" as well as "the best". The zone-less start time it wrote (`2026-12-22T11:00:00`) was already read in the business time zone (A-08), so no change was needed there.
- **Workload order (third dev run of D-59, 28/31):** dev-complex-02 did 14 of its 15 steps. The task went to `$s15.items[0].userId` of the workload list without the "available" filter: Bryce, deactivated, with the fewest tasks, so the step failed. Get team workload now lists available people first, each group least loaded first, so the first item is the person to give work to by construction; its description says so. A planner that does filter on available gets the same answer.
- **After the v4 run (not measured):** indirect-06 failed 3/3 in v4 because the planner called Get team workload with no team and no role, a pool of everyone, and the ticket went to someone outside support. The action now requires a team or a role (VALIDATION otherwise), so the repair round makes the planner choose the group. Found after the run and fixed without a supporting run; the report says so.

### D-60 Replay that works on another machine
- **Problem:** a reviewer replaying the recorded benchmark on another machine got "no recording" for most runs. Recordings are found by a hash of the exact request, and the request includes the retrieved candidates. Local embedding scores differ in their last digits between CPUs, enough to swap near-tied candidates or change which ones make the list. So the prompt differed while the model's recorded reply was still the right one.
- **Change:** replay looks for a recording in three ways, in order:
  1. the exact request;
  2. the same lines in another order (near-ties swapped);
  3. the run's nth recording of the same purpose, by position.

  Each cassette folder holds one scenario run, so the positions are that run's own. A folder holding an interrupted attempt and its rerun (a gap of more than 10 minutes) uses only the latest attempt. B0+'s tool replay uses the same position fallback.
- **Result:** at the recorded commit plus this change, on a different machine with no key, the replay matches the recorded outcome in 314 of 315 B1 runs (285/315 against the recorded 286) and in 105 of 105 B0+ runs.
- **Tests changed:** the baseline replay test asserted that a changed request finds no recording. That is the old behaviour this replaces; it now asserts the position fallback and that nothing is served past the run's recordings.

### D-61 A list for long summaries, business time only
- **Observed (live UI testing):** a 10-step onboarding request got one long paragraph back, with the call's time also given in UTC, and the draft email it wrote wasn't visible anywhere.
- **Decision:**
  - the summary instructions ask for a short list, one line per outcome, when a plan has more than 3 steps, for times in the business time zone only, and for a closing line on anything waiting for the user;
  - the UI renders paragraphs, lists and bold in the reply, and shows the written text of a single created record (an email, a note, a review reply) under its step. For that, the server now sends single records' data to the browser; lists are still stripped.
- **Why:** a long plan's result has to be scannable, and a draft is only useful if you can read it.
- **Not measured:** the prompt change came after the final live run. Replay can't test it, since replay returns the recorded summaries. Of the 19 eval turns that check reply wording, 2 have plans of more than 3 steps, and the rules they check (report failures, never claim a send) are unchanged.
- **Alternatives:** rendering the model's markdown as HTML (rejected: model text never becomes markup); leaving the summary as prose.

### D-62 Fixes from trying the quote-to-cash request in the UI
- **Observed (live UI, after the final run):** the quote-to-cash request (test-multistep-04, 3/3 in the benchmark) failed twice in the UI.
  - With the benchmark wording, the planner passed one contact as `$s1.items[0].id` to a `contactIds` filter, which expects a list. The quote search failed, and everything after it was skipped.
  - With a reworded request that lists the steps, the planner left out recording the acceptance (the quote was still "sent"), and searched for Colin's lead instead of his deal.
- **Decision:**
  - The executor wraps a single value in a list when the action's input schema says that field is a list. It's read from the schema, so it holds for every action without naming any.
  - "Convert accepted quote to invoice" says to record the acceptance first when the customer has only just said yes. That's always safe, since recording it again on an accepted quote reports the same state, which the executor already treats as unchanged (D-15).
  - "Mark opportunity won" and "Mark opportunity lost" list Search opportunities as a need, like the other deal actions.
  - Smaller: a step skipped because its dependency was skipped says "(skipped)", not "(failed)", and previews lead with the record's name instead of its timestamps.
- **Why:** a planner's choice between equivalent references shouldn't decide whether a plan runs.
- **Not measured:** these came after the final live run. Replay passes, but it replays the recorded plans, so it can't show the planner choosing differently. Four test scenarios use the changed actions (test-multistep-04, test-indirect-01, test-indirect-03, test-ambiguous-03).
- **Not done:** a planner rule that steps the user orders with "then" depend on the earlier ones. The deal was marked won although the payment steps were skipped. That's a prompt change with nothing to measure it against.
