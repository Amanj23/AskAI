# CLAUDE.md: rules for every agent working in this repo

## What this is
"Ask AI": a natural-language agent over a simulated business platform with 50 modules × 10 actions = 500 actions. Node 22 + TypeScript backend, Vue 3 chat UI. This is a hiring assignment, judged on agent design, quality and reliability, latency, cost, UX, and completeness.

Read these before you change anything:
- `docs/DESIGN.md`: the architecture and request flow
- `packages/core/src/types.ts`: **the contracts. Do not change them without being asked.**
- `docs/ASSUMPTIONS.md`: decisions already made (time zone, bulk threshold, baseline, and so on)

## Layout
`packages/core` agent · `packages/catalog` modules and handlers · `packages/store` data · `packages/server` HTTP/SSE · `packages/eval` evals and benchmark · `apps/web` UI · `config/` pricing and policy · `docs/` design.

## Commands
`pnpm i` · `pnpm test` · `pnpm typecheck` · `pnpm lint` · `pnpm dev` · `pnpm seed` · `pnpm smoke` · `pnpm eval`

## Hard rules
1. **No prompt-specific logic.** Never branch on words from an example prompt (e.g. `if (msg.includes('follow up'))`). Selection comes from retrieval and the planner only. This is a stated grading rule.
2. **No fake success.** Every handler validates input with Zod, reads or changes the store, and throws `ActionError` with a stable `code` on guard violations. Never return `{ success: true }` without doing the work.
3. **The core never names a module or action.** Anything module-specific lives in `packages/catalog`.
4. **Raw record data never goes into an LLM prompt.** Pass `ResultHandle.count` and `preview` (≤3 rows) only.
5. **The clock is injected.** Never call `new Date()` or `Date.now()` in handlers, the executor or the store. Use `ctx.clock.now()`.
6. **Determinism.** Seeded Faker only. No `Math.random()` outside seeded generators.
7. **Types:** strict TS, no `any` (use `unknown` and narrow it). Zod schemas are the source of truth for action I/O.
8. **Tests come with every change.** Don't edit an existing test to make it pass unless the task explicitly says the test is wrong.
9. **Small diffs.** One concern per change. If a change grows past ~400 lines, stop and report back.
10. **No new dependencies** beyond those listed in the task without asking.
11. **Never commit secrets.** `.env` is git-ignored, and `.env.example` documents the variables.
12. Leave README.md, docs/ and types.ts alone unless the task says to change them.

## Definition of done
Typecheck, lint and tests all pass. New behaviour has tests. No rule above is broken. The commit message is `type(scope): summary [task-id]`.
