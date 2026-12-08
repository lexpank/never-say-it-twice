**Their words:**
(none since the last entry; this follows the fixer agent's report)

**What I did:**
The Sonnet fixer agent reported Q1–Q7, P1, P2, P3 and P5 fixed in 3 commits (ff31173, e750bd3, 25b9974), 493 tests passing, and PreToolUse with 10 overrides and 800 folders down from 133 to 88 ms. I validated: tree clean with no stash, `npm run check` green, `./check` with no FAIL. I reran the reviewer's probes: the positive "Not every change to src/" line no longer breaks or blocks; a line reworded to positive via update_rule no longer escalates; the migration keeps the npm and .env forms; a Read rule ignores Bash writes; allow_once and forget work on CLAUDE.md overrides; no rule is made from a secret-named file. The 17 S16 tests (source replaced, deleted, moved; positive docs/** edits; unsupported hard rules refused; README table) pass. I noted in spec §9 that a restored identical line makes its block active again at once (by the per-checkout design) and that P4 remains.

**Files changed:** spec/16-guardrails.md (not committed)

**Where it stands:** done. S16 is closed; nothing pushed.
