# Ask AI: Design

Contracts live in `packages/core/src/types.ts`. This doc explains them. The decision record is in `docs/adr/`, and the options considered are in `docs/ARCHITECTURE-OPTIONS.md`.

## 1. Request flow

```
user message
  │
  ▼
[1] Session load ── context: focus entities, pending plan, ledger, compact turn summaries
  │
  ▼
[2] Retrieve (no LLM, ~25 ms): hybrid BM25 + local embeddings (RRF), long requests split into parts,
      look-alikes and `needs` lookups added → candidate actions (8 for triage; 15 for the planner, 25 when
      the request has 4+ parts; past the top 15 the cards are brief)
  │
  ▼
[3] Triage (fast model, 1 call, structured output)
      → route: direct | complex | followup | confirm_reply | clarify_reply | unsupported | smalltalk
      → module hints, a search query; for direct requests also the plan itself
  │
  ├─ confirm_reply ─► resume the pending plan (no planner call)
  ├─ direct, and triage's plan validates and previews cleanly ─► fast path (no planner call)
  │
  ▼
[4] Plan (strong model, 1 call): PlannerOutput = plan | clarify | unsupported | need_actions
  │
  ▼
[5] Validate (code): Zod-check args, resolve $refs and @dates, normalise record refs, find missing
      required params; errors go back to the planner once
      → clarify (missing or ambiguous) | confirm (policy) | execute
  │
  ▼
[6] Execute (code): dependency waves, reads in parallel, writes one at a time, forEach with bounded
      concurrency, operators in code, retries on retryable errors, at most 1 replan on a
      non-retryable failure; every step writes to the ledger; streams StepEvents
  │
  ▼
[7] Answer: a template for single-action results, otherwise the fast model summarises the
      ledger. A grounding check confirms every number in the answer appears in the ledger.
```

## 2. Action registry (packages/catalog)
- One file per module (`m28-invoices.ts`) exports a `ModuleDef`. `registry.ts` collects all 50 and checks invariants at startup (50 × 10, unique IDs).
- Most actions are built by **handler factories** (`get`, `search`, `create`, `patch`, `transition`, `link`, `unlink`). About 40 compute actions are `custom`.
- Each action declares `risk` (read | write | destructive | external). **Bulk** is decided at run time from the record count (see A-03).
- `needs` lists the lookup actions usually required to fill its inputs (e.g. `M06.A01 Create task` needs `M48.A03 List users` for the owner). The retriever adds these to the candidate set.
- **Adding a module = adding a file and one line in the registry.** The agent core never names a module or an action.

## 3. Store (packages/store)
- Typed in-memory collections, one per entity, plus an `outbox` (simulated SMS, email and publishing) and an `audit` log.
- `seed(seed=42, now)` builds deterministic, cross-linked fixtures with Faker, using a fixed seed and a frozen clock.
- `reset()` restores the seed snapshot. `snapshot()` and `hash()` exist for tests and evals.
- Fault injection (per action: `timeout`, `error`, `rate_limit`) lives in the catalog's registry wrapper, so the store stays a plain data layer.

## 4. Plan DSL
- Steps are either **action steps** (`action: "M03.A03"`, `args`) or **operator steps** (`op: filter | exclude | intersect | pick | sort | limit | assign_round_robin | if`).
- **References**: `$s1` (a step's result), `$s1.items[*].contactId` (a projection), `$item` (the current element inside `forEach`). JSONPath-lite only, resolved by code.
- **Symbolic dates**: `@now`, `@today`, `@tomorrow`, `@lastWeek.start`, `@lastWeek.end`, `@thisWeek.start`, `@today-15d`, `@today+7d`. They are resolved **once, at plan time**, against the session clock and time zone. Times relative to a future event (inside workflow or trigger definitions) are typed numeric fields on those actions (`dueInHours`, `delayHours`), never @dates. *(D-06, finding F1.)*
- **Previous-plan references**: `$last.<stepId>.created` and `$last.<stepId>.updated` resolve from the session ledger. Follow-ups on executed plans use them instead of re-searching or copying ids. *(F3.)*
- **Business definitions live in data and handlers, not in the prompt.** "Available" is a computed `available` field on team workload (active and under the team's capacity setting). "Replied" is a dedicated filter argument on conversation search. *(F4, F5.)*
- **Linking rule**: a record created *about* another record (a task for a lead, a draft for an invoice) must carry `relatedEntity`. The validator warns when a per-item create step has no link. *(F2.)*
- **Result handles**: every step produces a `ResultHandle` (`kind`, `count`, `ids`, `preview` with ≤3 rows, `data`). **Only `count` and `preview` are ever shown to an LLM.**
- Planner output is one of `plan`, `clarify` (question, options, missing fields) or `unsupported` (reason, nearest actions). If the JSON is invalid, there is one repair attempt with the validation errors, then the request fails honestly.

### 4.1 What the planner sees (fixes "data it hasn't seen")
- For every entity touched by a retrieved action: a **compact entity card** with field names, types, enum values and one sample row (from the seed), so filters name real fields and real enum values.
- **Retrieval guards against overlap traps:**
  - Module-diversity quota: at most 6 actions from one module in the top-k, so look-alike actions from other modules make the list.
  - Overlap groups: actions with near-identical names across modules ("send", "draft", "cancel", "assign owner", "publish") are tagged, and when one is retrieved its look-alikes come along with a one-line "use when" note.
  - Escape hatch: the planner may return `need_actions` with a search phrase. This triggers one extra retrieval and one more planner call, counted in cost.
- **Data-dependent steps:** when a filter targets a field whose values the planner can't know (e.g. "has not replied"), the planner must use a catalog action that answers it (e.g. `M11.A10 List unanswered conversations`) rather than guess a field. If no such action exists, it emits a read step followed by `replan` (capped by config, default 1).
- Operators: `filter` (eq, neq, in, nin, gt, gte, lt, lte, contains, exists, and date comparisons with @dates), `exclude`, `intersect`, `pick`, `dedupe`, `sort`, `limit`, `group_count`, `assign_round_robin`, `if`.

### 4.2 Execution and failure semantics
- Step states: `pending → running → done | failed | skipped`. A failed step **skips every dependent step** (shown as skipped, with the cause). Independent branches keep running.
- Retries: only for `ActionError.retryable` (injected timeouts or rate limits) **and** only on reads or idempotent writes. Up to 2 retries with backoff, each counted in the trace and the cost.
- `forEach` reports per-item results. Partial success is reported as "10 created, 2 failed (reason)".
- Every write carries an **idempotency key** (`turnId:stepId:itemKey`). Replaying a step after a replan, or a follow-up delta, can't create duplicates.
- One bounded replan on a non-retryable failure when the planner can route around it (e.g. a guard error); otherwise the failure is reported.
- The final answer is generated only from the ledger, with a status line per step.

## 5. Confirmation policy (code, not LLM)
A plan needs confirmation if any write step is:
- `destructive` (archive, delete, void, cancel, revoke, deactivate, merge, remove)
- `external` (send, publish, launch, schedule outbound)
- **bulk**: writes to more than 3 records

The plan checklist and the confirmation are **one card**, not two prompts. For each step it shows the action, the target count and up to 5 example records. The user can confirm, cancel, or reply with a change (a follow-up that patches the pending plan). Reads that feed the preview run before the card is shown, so the counts are real. Writes run only after confirmation.

**Compensating writes** in a post-execution follow-up (cancel, revert) always need confirmation, regardless of count.

## 6. Context and follow-ups
`SessionContext` keeps:
- `focus`: the last referenced IDs per entity type, for "them" and "that invoice"
- `pending`: a plan waiting for confirmation or clarification
- `lastPlan` and `lastFilters`
- `ledger`: which records each executed step created, updated or deleted, with before/after values
- `turnSummaries`: one line per turn, never the raw transcript

Follow-up handling:
- **Before execution** (the plan is pending): the planner gets the pending plan plus the new message and returns a **patched plan**.
- **After execution**: the planner gets the last plan, a ledger summary and the new message, and returns a **delta plan** that changes the existing records (e.g. cancel tasks for non-Facebook leads, update due dates) instead of re-running creation. Duplicate prevention is checked by state assertions in the evals.

## 7. Observability, cost and latency
- Every LLM call, retrieval, policy decision and tool call is a `TraceSpan`, written to JSONL and streamed to the UI's trace drawer.
- Cost = token counts × `config/pricing.json` (cache reads and writes priced separately). Retries are counted.
- Metrics per request: TTFUR (first event of kind `plan | clarify | unsupported | final`; a plan waiting for confirmation counts), end-to-end time, LLM call count, tokens, cost.

## 8. Packages

| Package | Owns | Depends on |
|---|---|---|
| `core` | types, DSL resolver/validator, executor, policy, context, agent orchestration, tracer, LLM client, retriever | nothing (works through the generic `Registry<TStore>` and `HandlerContext<TStore>` interfaces) |
| `catalog` | 50 module files, factories, custom handlers, registry, fault injection wrapper | core (types), store |
| `store` | entities, seed, reset, snapshot/hash, clock, outbox, audit | core (types and `ActionError` only) |
| `server` | Fastify HTTP + SSE, admin endpoints | core |
| `eval` | scenarios, runner, assertions, smoke test, report, baselines B0 and B0+ | core, catalog, store |
| `apps/web` | Vue chat UI | server (HTTP) |

## 9. Security

The main risk with an agent like this is a model doing something it shouldn't: because a request was misread, or because text it reads tells it to. The design keeps the model away from the decisions that matter.

**What protects the data:**
- **The model can't skip confirmation.** Code decides it from each action's risk tag and the real number of records affected (§5, ADR-005). A plan that deletes, sends, publishes or touches more than 3 records always shows a card, however the plan was produced.
- **The model can only use the catalog.** Every plan is validated against the registry and each action's Zod schema before anything runs. An unknown action, a wrong argument or a reference to a missing step is rejected. Handlers enforce business rules with `ActionError` guards, and a failed guard changes nothing.
- **Little record data reaches the model.** Prompts get counts and at most 3 preview rows, with strings cut to 120 characters (CLAUDE.md rule 4). The full data stays in the executor.
- **Replies are checked.** A model-written reply that states a number found in neither the request nor the results is replaced with a plain report (D-32).
- **Model text is never markup.** The UI escapes everything; the reply's lists and bold are built as structure, not HTML.
- **The API key stays local.** It's read from `.env`, which git ignores. The committed recordings were scanned for keys and auth headers.

**What this build doesn't cover:**
- **Prompt injection through stored data.** Text inside records (an inbound email, a review, a contact's name) can reach the planner in preview rows. Instructions planted there would still hit the confirmation gate for risky actions, but small ordinary writes (a task, an owner change on up to 3 records) run without a card. The seed data is synthetic, so this is untested here. In production I'd mark record text as data in the prompt, and require confirmation for any plan that came after reading inbound content.
- **No authentication.** There's one admin user (A-16), and the server listens only on 127.0.0.1. The reset endpoint is open for the same reason.
- **No per-user limits.** Nothing caps how often a user can call the model, and the only cap on message size is Fastify's default 1 MB request body.

**For production:** sign-in and per-user permissions checked in the executor (not the prompt), the user's role passed to the confirmation policy, rate and size limits per user, and an audit log of every executed plan (the store already keeps one per change).
