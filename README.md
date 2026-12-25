# Ask AI

A chat assistant that does work inside a simulated business platform: 50 modules, 10 actions each, 500 in all. You type what you want in plain language ("move Bryce's open tasks to whoever on the sales team has room"), and it finds the right actions, shows you a plan, asks before anything risky, runs it and tells you what happened.

Backend is Node 22 + TypeScript, UI is Vue 3. Plans are written by Claude Sonnet 5.5; triage and summaries use Claude Haiku 5.5.

Final benchmark on the 105-scenario test set: **90.8% task success** (3 runs each), against 76.2% for a tool-calling baseline, at about a quarter of its cost per successful task. Details, including the targets I missed, are in [docs/BENCHMARK_REPORT.md](docs/BENCHMARK_REPORT.md).

## Running it

You need Node 22 and pnpm.

```bash
pnpm i
cp .env.example .env        # then put your key in ANTHROPIC_API_KEY
pnpm dev                    # API on :8787, chat UI on :5173
```

Open http://localhost:5173. The server (and `pnpm ask`) reads `.env` from the repo root on start-up, and warns in the terminal if it can't find a key. Port 8787 is only the API; opening it in a browser just points you to the UI.

The first start downloads a small embedding model for search (bge-small, about 34 MB). After that it starts in a couple of seconds.

Other things you can do:

| Command | What it does |
|---|---|
| `pnpm seed` | Rebuild the demo data (seed 42). **Reset demo data** in the UI does the same for a running server |
| `pnpm ask "..."` | Send one request from the terminal, without the UI (`pnpm ask` alone opens a prompt) |
| `pnpm test` / `pnpm typecheck` / `pnpm lint` | The usual checks |
| `pnpm smoke` | Call all 500 actions once against the seeded data |
| `pnpm eval:verify test` | Prove every scenario's expected outcome against real data, with no model calls |
| `pnpm eval test --system b1 --runs 3` | Run the benchmark live (needs a key, about $7) |
| `pnpm eval:replay` | Replay the final benchmark from its recordings (no key, no cost) |

**Live, record and replay.** Everything runs **live** by default: the UI, `pnpm ask` and `pnpm eval` all call the API with the key from `.env`. `LLM_MODE` changes that for evals:
- `record`: run live and save every request and reply;
- `replay`: answer from those recordings, with no key and no cost.

`pnpm eval:replay` does a replay of the final benchmark for you (see Evaluations).

Environment variables are documented in `.env.example`. The defaults are fine for everything above.

## How a request works

```
message ─► retrieval ─► triage (Haiku) ─┬─► fast path: triage's one-action plan ─────────┐
                                        └─► planner (Sonnet): full plan ─► validate ────┤
                                                                                        ▼
                     preview reads ─► confirmation policy ─► execute ─► answer (template or Haiku)
```

1. **Retrieval** (no model, about 25 ms) picks candidate actions out of the 500: BM25 plus local embeddings, fused with reciprocal rank fusion. Long requests are split into parts and each part gets its own slots. Each action lists the lookups it usually needs ("Create quote" needs "Search products"), and those come along automatically.
2. **Triage** (one Haiku call) decides what kind of message it is: direct, complex, follow-up, a reply to a question, a yes/no to a confirmation, unsupported, or small talk. For a direct request it also writes the plan itself, so simple things never reach the bigger model. About a third of requests take this path, at 1.4 s median to first response.
3. **The planner** (one Sonnet call) writes a plan in a small JSON language: action steps, plus operators that run in code (`filter`, `exclude`, `sort`, `assign_round_robin`, `if`, and so on). Steps refer to earlier results (`$s1.items[*].contactId`), and dates are symbolic (`@lastWeek.end`, `@tomorrow 15:00`) and resolved in code against the clock. The model never does date arithmetic or set logic itself.
4. **Validation** checks every argument against the action's Zod schema and every reference against the steps before it. Mistakes go back to the planner once, with the errors listed.
5. **Preview** runs the read-only steps first, so the plan card shows real counts and real records.
6. **Confirmation** is decided in code, not by the model. A plan needs a yes if any step is destructive (delete, cancel, archive…), external (sends, publishes, takes payment) or bulk (more than 3 records). It's one card for the whole plan, so saying no leaves nothing half-done.
7. **Execution** runs the steps in dependency waves, with reads in parallel. A failed step skips only the steps that depend on it. Every write has an idempotency key, so a retry or a follow-up can't create duplicates.
8. **The answer** is a template for single changes. Reads and multi-step results get a short Haiku summary, and a grounding check rejects any number in it that isn't in the results.

The model never sees raw records: only counts and a preview of at most 3 rows per step. More detail is in [docs/DESIGN.md](docs/DESIGN.md), and the reasoning behind each choice is in [docs/DECISIONS.md](docs/DECISIONS.md).

### Choosing actions

Many actions look alike across modules ("send", "cancel", "assign owner" exist in a dozen places). Look-alikes are tagged with an overlap group and a one-line "use when", and when one is retrieved its look-alikes come with it, so the planner chooses between them knowingly.

If the planner still can't find what it needs, it can ask for more actions itself (`need_actions`, up to two rounds) before it's allowed to say something can't be done. Triage also gets a one-line directory of all 50 modules, so "what can you do?" gets a real answer.

Business definitions live in code, not in the prompt. "Available" means active and under the team's task capacity. "Replied" means an inbound message after the lead was created. The actions compute these, so the model never has to guess fields.

### Context and follow-ups

The session keeps the last plan, what each step created or changed, the records in focus, and one line per earlier turn; never the transcript. So "only the Facebook ones" after a bulk task creation cancels the tasks that no longer fit, instead of creating everything again. A reply to a question keeps the candidates the original request had.

## The catalog

Each module is one file in `packages/catalog/src/modules/` exporting a `ModuleDef` with its 10 actions. Every action has:
- a name and description;
- 3–5 synonyms;
- a Zod input and output schema;
- a risk tag;
- the lookups it needs;
- a handler that validates, changes the store and throws an `ActionError` with a stable code when a business rule says no.

Most actions are built from factories (`createAction`, `searchAction`, `patchAction`, `transitionAction`…); about 40 have custom handlers. [docs/MODULE-GUIDE.md](docs/MODULE-GUIDE.md) is the authoring guide.

**Adding a module.** Write the module file and pass it to the registry:

```ts
const registry = createRegistry([...MODULES, warrantyClaims]);
```

Nothing in the agent changes; the core never names a module or an action. `packages/server/src/extensibility.test.ts` does exactly this with a module 51 and runs a request through the unchanged agent.

Doing that showed three bits of friction:
- `createRuntime` has no option for extra modules (the test passes the registry in through `decorateRegistry`);
- a module with a new kind of record needs a store change too;
- `defineModule` insists on exactly 10 actions, which is a rule of this catalog, not of the framework.

## What's real and what's mocked

**Real:**
- the model calls (Anthropic API) and the search, with local embeddings;
- the plan language, validation, confirmation policy and executor;
- all 500 handlers, with their input checks and business rules;
- the cost and latency figures, all measured.

**Mocked:**
- **The data** is in memory, generated with a fixed seed (42), and resets on restart.
- **The clock is frozen** at 17 Dec 2026, 10:00 IST, so "last week" and "tomorrow" always mean the same days.
- **Nothing leaves the process.** Emails, SMS, publishing and payments go to an in-memory outbox that the tests inspect.
- **Users:** there's one admin user and no sign-in.
- **Failures** in the failure scenarios are injected (timeouts, rate limits, errors) per action.

## Evaluations

There are two scenario sets:
- **Dev set** (31 scenarios): the one I tuned against.
- **Test set** (105 scenarios): held out, covering all 50 modules and 8 categories (direct, indirect, multi-step, conditional, follow-up, ambiguous, failure, unsupported). 14 of them are tagged `unseen`.

Each scenario has the user's turns, what should happen (plan, question, refusal), whether a confirmation is expected, and assertions on the final state of the store. [docs/SCENARIOS.md](docs/SCENARIOS.md) has the format.

`pnpm eval:verify` checks the scenarios themselves without any model calls:
- the expected actions must produce the expected state;
- doing nothing must fail;
- every record id must be findable without knowing it already.

All 105 test and 31 dev scenarios pass this.

Targets were written in [docs/BENCHMARK_TARGETS.md](docs/BENCHMARK_TARGETS.md) and committed alone before each run.

**Reproducing.** Every live call in the final run was recorded, and the recordings are in `bench/results/v4`. To replay the whole benchmark with no key and no cost:

```bash
pnpm eval:replay
```

It runs the measured code (tag `benchmark-v4`) against the recordings and prints both systems' results. [bench/results/v4/README.md](bench/results/v4/README.md) explains what it does and what to expect.

## Results and trade-offs

| | Ask AI | B0+ (tool-calling loop) |
|---|---|---|
| Task success | 90.8% | 76.2% |
| Conditional + multi-step | 92.9% | 81.8% |
| First response p50 / p95 | 3.3 s / 7.7 s | 4.9 s / 12.1 s |
| Cost per successful task | $0.022 | $0.088 |

The baseline, B0+, is the simple approach done properly: native tool use over the top 20 retrieved actions, with prompt caching and trimmed results. Ask AI wins mainly because:
- set logic and dates run in code, not in the model;
- direct requests skip the big model;
- the planner sees short action cards and never raw data.

It pays for that with more machinery, and with a few failure modes the baseline doesn't have. A plan written up front can't adapt mid-way the way a loop can. In v3 the baseline was still ahead on conditional scenarios (92.9% against 85.7%); v4 turned that round.

**Missed targets:**
- direct p95: 5.1 s against 5 s;
- complex p95: 13.0 s against 12 s;
- the margin over B0+ on conditional and multi-step: +11 points against +15.

The report has the full table, the failures, and how much to trust each number.

## Known limitations

- **Long plans are the slowest part.** Complex requests at p95 take 13 s, mostly the planner writing a long plan, plus a repair or replan round now and then. Triage is a third of all request time.
- **Ambiguity is the shakiest category** (81.5%). The agent sometimes acts where it should ask, or asks where it could have found the answer.
- **The model only sees 3 rows of any result.** That keeps data out of prompts but means it can't pick from a long list it hasn't seen. Stages by name and the workload's "available first" order were added for exactly this.
- **One plan per request.** A plan is written up front and replanned at most once. A loop that reacts to every result would cope better with surprises, at a higher cost.
- **The test set isn't fully held out any more.** I fixed failures found on it after v1 and v2 (all general fixes, with no scenario wording in code). The report treats the earlier `unseen` score as the clean number.
- **One fix has no supporting run.** The workload action requiring a team or role was found after the final run, so it isn't in the reported numbers.
- **No real integrations, auth or persistence.** The in-memory store and a single admin user are deliberate for this exercise. What protects the data, and what a production build would add, is in DESIGN §9 (Security).

## Going beyond 500 actions

Retrieval is the part that has to scale, and it doesn't depend on a model.
- **Search cost and the candidate count don't grow with the catalog.** BM25 and the embedding index cost about 25 ms at 500 actions. A few thousand would need an approximate vector index (HNSW) instead of the brute-force scan. Action embeddings are cached on disk and only recomputed when an action's text changes.
- **The module directory triage sees is about 730 tokens for 50 modules.** Past a few hundred modules it would become two levels: areas first, then the modules in the chosen area.
- **The quality work is in the catalog data:** synonyms, "use when" lines, overlap groups and `needs`. Each new module needs those written well. The eval tooling (`eval:verify`, the offline recall script in `packages/eval/src/retrieval`) is how I'd check a new module before shipping it.
- **For per-customer catalogs,** the registry is already built from a module list, so each tenant could get its own.

## How I used AI

I built this with Claude: Opus for planning, design review and diagnosis, and Sonnet sub-agents for most of the implementation, one small change at a time.

I made the architecture and design decisions. I shared my thinking on the design and the research, brainstormed it with Claude, and Claude implemented the choices. Some of those decisions:
- plan-then-execute over a tool-calling loop;
- which prompt size to make the default, after comparing variants on the dev set;
- limiting the long-request retrieval changes to complex requests;
- what to leave out when a measurement said it didn't help.

**I also:**
- set the rules in `CLAUDE.md` (no prompt-specific logic, no raw data in prompts, tests with every change);
- reviewed the diffs;
- tested the system in the UI, which is where several of the last fixes came from.

Every change came with tests. The decisions log (`docs/DECISIONS.md`) records what was tried, the evidence, what was chosen and what was rejected, including the ideas that measured worse.

## Repo layout

| Path | What's there |
|---|---|
| `packages/core` | The agent: retrieval, triage, planner, plan language, validation, policy, executor, tracing. Names no module or action |
| `packages/catalog` | The 50 modules and 500 handlers |
| `packages/store` | Entities, seeded data, frozen clock, outbox |
| `packages/server` | HTTP + SSE API |
| `packages/eval` | Scenarios, runner, assertions, smoke test, baselines, reports |
| `apps/web` | The chat UI |
| `config/` | Model pricing |
| `docs/` | Design, decisions, assumptions, targets, benchmark report |
| `bench/results/v4` | The final run's reports and recordings |
