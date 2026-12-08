**Their words:**
(none since the last entry; this follows the review agent's report)

**What I did:**
The fresh-context review agent reported on S22 with probes. Checks were green twice, and much was verified OK. It found:
- **H1:** a cloned repo can get its own code run at session start, by committing a stats.json with a matching hash next to a preinstall script and a backed rule.
- **H2:** one success after two failures lifts a lesson's probation.
- **M1:** with one rule shown, any "yes, always …" confirms it, even when it says the opposite.
- **M2:** `remember` with the same text silently lifts probation.
- **M3:** a shared pre-push hook proves only its first rule.
- **L1:** the force-push test writes a commit object into the user's repo.
- **L2:** a check's grandchild processes survive a timeout.
- **L3–L8:** smaller items: lost deny counts, parallel calls counted as alternatives, a raw word in the intent key, `status: active` lifting probation, hooksPath, the cache key.

I wrote the findings into the spec with fixes. For H1 the rule is that nothing read from the project decides what runs: only text the plugin regenerates itself from validated parameters may run, and only when the file equals it exactly. I started a Sonnet fixer agent on all of them, H1 first. It is still running.

**Files changed:** spec/22-evidence.md (not committed)

**Where it stands:** not finished: the fixer is running; then my own validation (I'll rerun the H1 attack myself), then the local part of S23.
