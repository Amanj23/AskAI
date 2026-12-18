# ADR-002: Hybrid local retrieval to select from 500 actions

**Status:** accepted (18 Dec)

**Context:** 500 tool schemas don't fit a prompt affordably. Many actions share names across modules ("send", "cancel", "assign owner").

**Decision:** Retrieve over action cards (name, description, synonyms, paraphrases) with BM25 plus local embeddings (bge-small, transformers.js), combined by reciprocal rank fusion. Then apply module and entity boosts, a per-module diversity quota, overlap groups, and `needs` expansion. The planner can ask for more via `need_actions`.

**Consequences:**
- About 10 ms and no API cost.
- Recall@k is measurable without an LLM.
- Card quality matters. Paraphrases are generated offline and never from eval prompts.
