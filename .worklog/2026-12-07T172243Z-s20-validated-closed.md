**Their words:**
(none since the last entry; this follows the fixer agent's report)

**What I did:**
The Sonnet fixer agent reported S20.1 done in 10 commits (8da25e6..95474d7): whole-command checking by segment with a 2 KB subject cap (an uncheckable segment is denied while a block rule is live), all lock waits on the shared deadline, the V8 linear regex engine (enabled in code with `v8.setFlagsFromString`, not a launch flag; lookaheads rewritten; fallback heuristic), showings tallied in PreToolUse, a deny record retried once, one write for Glob/Grep recall, checked learned and CLAUDE.md patterns, a line for rules beyond 500, and a fairer bench plus a fork-free `run.sh` with a compile cache. Ordinary PreToolUse p50 is about 65 ms; p95 69–105 ms sequential over 3 runs. I validated: tree clean, no stash, checks green, `./check` no FAIL. Through `run.sh` in a scratch project: a padded `npm install` is denied, a stored `(?:\w\w?)+$` rule returns in 54 ms on its worst case (was 40 s), `pnpm install` passes, no stderr; the runtime V8 flag works here. The fixer's notification said it still had background work; I checked that no further commits appeared. I wrote the results into spec §Validation.

**Files changed:** spec/20-hot-path.md (not committed)

**Where it stands:** done. S20 is closed; next is S21 (recall ranking). Nothing pushed.
