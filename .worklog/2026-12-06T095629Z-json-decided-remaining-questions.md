# JSON chosen for the store; what's left to decide

**Their words:**

JSON sounds good, what else should we decide?

**What I did:**

- I updated `spec/00-plan.md` to draft 3. Q3 is decided as JSON files as the source of truth, with writes that replace the whole file in one step and a lock file, and no SQLite. The rule store path is now fixed as `.claude/memory/rules.json`.
- I listed the open questions that remain (Q2, Q4–Q10), each with my recommendation, so they can accept or change them in one go.

**Files changed:** `spec/00-plan.md` (gitignored)

**Where it stands:** waiting for them to answer the remaining open questions. After that I finish the plan and start the S1 tech spec.
