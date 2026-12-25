# Eval scenario format

Scenarios are YAML files in `packages/eval/scenarios/{dev,test}/<id>.yaml`. **Dev** (31) is used while building and tuning. **Test** (105) was written separately and is what the benchmark reports; how far it stayed held out is in the benchmark report (A-18).

## Shape

```yaml
id: dev-complex-01
category: multi_step        # direct | indirect | multi_step | conditional | follow_up | ambiguous | unsupported | failure
modules: [M03, M11, M21, M49, M06]   # modules the correct solution touches (coverage matrix)
seed: 42                    # default 42
now: 2026-12-17T10:00:00+05:30   # default; frozen clock
faults:                     # optional, failure scenarios only
  - { action: M06.A01, mode: error, times: 2 }   # mode: timeout | rate_limit | error; times = how many calls fail
notes: one line on what this scenario tests

turns:
  - user: "Find leads created last week who have not replied, …"
    expect:
      outcome: plan              # plan | clarify | unsupported | answer (read-only reply)
      confirmation: true         # a confirmation card must be shown (destructive / bulk / external)
      confirm: yes               # yes (default) | no (user cancels) | "<text>" (user replies with an edit)
      actions_include: [M03.A03, M21.A03, M03.A05, M06.A01]
      actions_include_any: [[M11.A02, M11.A10, M03.A03]]   # each inner list: at least one must appear
      actions_exclude: [M13.A03, M28.A08]
      params:                    # partial deep match on the args of the FIRST call of that action (after $ref and @date resolution)
        M03.A03: { createdFrom: "2026-12-07T00:00:00.000+05:30" }
      response_mentions: []      # substrings the final answer must contain (case-insensitive), e.g. counts
      response_must_not: []      # e.g. ["sent"] for draft-only tasks
    oracle:                      # what a perfect agent executes for this turn (used only to verify the expected answer)
      - { action: M03.A03, args: { createdFrom: "...", createdTo: "...", replied: false, limit: 200 } }
      - …

assertions:                  # checked on the final store after all turns: declarative, no code strings
  - { collection: tasks, where: [{ field: relatedEntity.entity, op: eq, value: leads }, { field: createdAt, op: gte, value: "@now" }], count: { eq: 10 } }
  - { collection: leads, ids: [led_0131, …], each: [{ field: ownerId, op: in, value: [usr_0005, usr_0006, usr_0007] }] }
  - { outbox: { delta: { eq: 0 } } }
  - { unchanged: true }          # store hash identical to the seed (cancel, unsupported, read-only)
```

Assertion kinds:
- **count**: records in `collection` matching `where` (FilterCond[], with symbolic dates resolved against the frozen clock): `{eq|gte|lte}`.
- **each**: every record in `ids` (or matching `where`) satisfies the conditions.
- **record**: `{ collection, id, matches: {field: value} }` partial deep match.
- **outbox**: change in outbox size vs the seed.
- **unchanged**: store hash equals the seed hash.
- **distribution**: `{ collection, where, groupBy: ownerId, maxSpread: 1 }` (round-robin fairness).

## Verification of expected answers (no LLM)
`pnpm eval:verify` runs, for every scenario:
1. **Oracle run:** reset the store, apply each turn's `oracle` calls through the real handlers, then check every assertion. **All must pass.**
2. **Null run:** reset the store and do nothing. For scenarios that change state, **at least one assertion must fail** (proves the assertions test something). For `unchanged` scenarios the null run passes by definition.
3. Schema checks: action ids exist, `params` keys exist in the action input, categories are valid, and the coverage matrix covers all 50 modules (test set).

Expected answers are therefore checked against real data, not hand-typed guesses (R-43, R-48).

## Writing rules
- Write user messages the way a busy owner types: vary phrasing, and include typos in ~20% of them. Don't copy the brief's wording except in the 5 named brief scenarios (dev set only).
- Every write scenario needs at least one `count`/`each`/`record` assertion **and** a guard against side effects (e.g. `outbox delta 0` for draft-only work).
- Ambiguous scenarios: turn 1 expects `outcome: clarify`, and turn 2 answers it. Unsupported: `outcome: unsupported` plus `unchanged: true`.
- Failure scenarios: use `faults` or a guard violation (e.g. void a paid invoice). Assert partial results and that the answer reports the failure.
