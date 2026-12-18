# C1.5 Planner spike: findings (dry run, 18 Dec)

## What was run
- 23 real catalog actions (`actions.json`), entity cards (`entities.md`), the draft planner prompt (`planner-prompt.md`, ~2.9k tokens), and 7 cases (`cases.json`): the brief's direct, indirect, complex and conditional examples, a follow-up on a **pending** plan, a follow-up on an **executed** plan, and an unsupported request.
- **No API key was available**, so the planner was played by isolated Sonnet agents. Each one read only its own rendered prompt (`prompts/<case>.txt`), with no access to the expected answers or other cases. This tests **the DSL and the prompt**, not latency or token cost.
- Every output was checked by `spike.ts validate`: known actions and args, required args, `$ref`s pointing to earlier steps, `$item` only inside `forEach`, known symbolic dates, limit ranges, plus the per-case expectations. Then each plan was **read by hand**, because the checker only checks structure.

## Results

| Version | Valid (checker) | Semantically right (manual review) |
|---|---|---|
| v1 (`out/v1/`) | 5/7 | 3/7 fully right: direct, conditional, unsupported. The other four had the issues F1–F5 |
| v2 (`out/`) | **7/7** | **7/7** |

Highlights that held in both versions:
- **Conditional:** drafts (`M13.A01`) and never sends; the exclusion is done with an operator, by `contactId`.
- **Executed follow-up:** updates and cancels existing tasks instead of creating duplicates.
- **Unsupported:** says so honestly and names the nearest actions.

## Findings → changes

| # | Finding (v1) | Change (v2, and into DESIGN.md) |
|---|---|---|
| F1 | Inside a workflow definition the planner invented `@now+1d`, because there was no way to say "24h after each future event" | @dates are resolved **once, at plan time**. Workflow and trigger actions get typed relative fields (`dueInHours`, `delayHours`), and the M16 step schema is now typed |
| F2 | Tasks created per lead had no `relatedEntity` in one run, which breaks later follow-ups | Linking rule in the prompt, plus a validator warning |
| F3 | The executed follow-up copied 10 ids from context text and used `limit: 500` | New `$last.<stepId>.created/updated` refs resolved from the ledger; limits stated on inputs; Zod rejects out-of-range values (with one repair attempt) |
| F4 | "Available reps" was read as "active" (ignored capacity) | Business definitions live in data: team workload returns `available` |
| F5 | "Replied" was defined two different ways across runs | A dedicated `repliedAfterField` argument on conversation search, so the definition is in the handler, not the LLM |
| F6 | **Plan length drives the first useful response.** v2 complex = 14 steps ≈ 550 output tokens; pending follow-up ≈ 510 | (a) Stream the plan and show steps as they are parsed; (b) let lookup args accept names (`teamName: "Sales"`) resolved by the entity resolver, which removes 3-step lookup chains; (c) measure in the live run before deciding |
| F7 | Plans used nested paths (`relatedEntity.id`) and indexes (`$s8.items[0].id`) | The resolver and operators support dot paths and `[n]` indexes (added to C3.2 tests) |
| F8 | The system prompt is ~2.9k tokens with 23 actions; at k=20 retrieved actions it will be similar | Fits comfortably; the static part (rules + DSL) is cacheable; action cards come after the cache breakpoint |

## Still open (needs the API key)
- Real latency (time to first token, total) and token counts for Sonnet 5.5 vs Haiku 5.5 as planner: `tsx spike/spike.ts live claude-sonnet-5-5`, then `... claude-haiku-5-5`.
- Run-to-run variance at temperature 0 (3 runs per case).
- Whether Haiku is good enough to plan simple multi-step cases (a possible cost lever).

## Caveat
Stand-in agents are not the production API: different sampling, and no real structured-output mode. Treat validity rates as indicative only. The live run replaces these numbers.
