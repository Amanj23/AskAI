# ADR-005: Confirmation policy in code, not in the LLM

**Status:** accepted (18 Dec)

**Context:** The catalog requires confirmation for destructive, bulk and external operations. An LLM deciding when to ask is inconsistent and untestable.

**Decision:** Each action declares its `risk`. "Bulk" means more than 3 records, counted at run time from real resolved data. The policy is a pure function over the validated plan. Plan and confirmation appear as one card. Compensating writes are always confirmed.

**Consequences:**
- Deterministic and unit-testable.
- The LLM can't skip the safety step.
- The threshold is a disclosed assumption (A-03).
