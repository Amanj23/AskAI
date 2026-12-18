# ADR-001: Plan-then-execute with a typed DSL, not a ReAct loop

**Status:** accepted (18 Dec)

**Context:** The brief's hard cases (complex, conditional, follow-up) are set operations over lists of records, and latency, cost and quality are weighted equally. A ReAct loop needs 6–12 LLM calls per complex task and re-reads raw results each turn.

**Decision:** One planner call emits a typed plan (action steps and code operators, connected by `$ref`s). A deterministic executor runs it. ReAct is kept as the baseline (B0/B0+).

**Consequences:**
- About 2–3 LLM calls per complex task.
- Exclusions and conditions are exact.
- The plan is the first useful response and the unit that follow-ups patch.
- Cost: we must build a validator and an executor, and handle data-dependent steps with a bounded replan.
- See ARCHITECTURE-OPTIONS.md.
