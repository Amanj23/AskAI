# ADR-004: In-memory seeded store with a frozen clock

**Status:** accepted (18 Dec)

**Context:** Evals must check final data state and be reproducible. Relative dates ("last week", "overdue by 15 days") make results depend on when they run.

**Decision:** Typed in-memory collections, seeded deterministically (Faker, seed 42), with snapshot, reset and hash. An injected clock is frozen at `2026-12-17T10:00+05:30` for evals. Time zone is Asia/Kolkata. External effects go to an outbox. Fault injection is per action.

**Consequences:**
- Fast and reproducible, with nothing to install.
- No persistence across restarts (listed as a limitation).
- A second seed is run to show nothing is tuned to seed 42.
