# S4 review documented; S4.1 fix agent started

**Their words:**

(no new message from them; this entry covers the S4 review agent finishing)

**What I did:**

- The fresh-context review agent reported on S4 (it said it changed no repo files). Its findings:
  - 2 critical: a fresh or not-yet-created branch expires or stales the rule, and the squash-merge heuristic expires live rules and misses real GitHub squashes;
  - 6 important, including that a "stale" status written to the committed `rules.json` dirties the tree and blocks `git checkout`;
  - minor ones.
- I added the findings table with an S4.1 fix per row as §11 of `spec/04-lifecycle.md`.
- Row 5 moves "stale" (a per-machine, working-tree fact) to gitignored `state/` and keeps only real expiries in the committed `rules.json`. That narrows their decision 4 ("committed"). I approved it for the fix pass, because the current behaviour breaks `git checkout`, and I'm flagging it to them so they can overrule.
- I started a Sonnet helper agent (with ponytail) to implement S4.1 and re-run the reviewer's scripts before and after. It hasn't reported yet.
- I didn't reproduce the findings myself this time. I'll check them when I validate the fixes, including a live merge test.

**Files changed:** `spec/04-lifecycle.md` (gitignored)

**Where it stands:** the S4.1 fix agent is running; then my validation, then the S5 build. Waiting for them on the decision-4 change.
