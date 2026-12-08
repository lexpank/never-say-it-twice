**Their words:**

(none since the last entry: this turn started from the live-test agent's report)

**What I did:**

- The live-test agent reported 9 real `claude -p` runs on sonnet.
  - Passing: capture with who/when/why, the CLAUDE.md npm rule going ⚠ → ⛔ → deny → allow_once, the src/legacy path rule, no noise on ordinary tasks, valid memory files.
  - Failing: a rule naming a dotted file (`./deploy.sh`, `yarn.lock`) is never enforced, because the clause is cut at the first dot. Also, undoing a forbidden edit and actions the user explicitly asked for count as breaks, and the sticky warning shows even after allow_once.
- It said it changed nothing in the repo and cleaned up its scratch files.
- I wrote the findings as G1–G6 into spec/09-improvements.md and started a Sonnet agent to implement them (S9.3). It is still running.

**Files changed:**

- spec/09-improvements.md (live-test findings, S9.3)

**Where it stands:**

Not finished: waiting for the S9.3 fix agent, then my validation.
