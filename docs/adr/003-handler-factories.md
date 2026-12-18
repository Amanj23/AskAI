# ADR-003: Declarative modules with handler factories

**Status:** accepted (18 Dec)

**Context:** We need 500 handlers in a few days, each with real validation and state changes, and registration must be extensible.

**Decision:** Each module is one file that declares its entity, state machine and 10 actions. Most actions come from 7 factories (get, search, create, patch, transition, link, unlink). About 40 compute actions are hand-written. A registry checks the invariants at startup.

**Consequences:**
- Consistent behaviour and errors.
- Adding module 51 means adding one file.
- Factory bugs affect many actions, so the factories carry the heaviest tests, and a 500-handler smoke test runs in CI.
