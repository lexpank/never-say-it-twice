**Their words:**
(none since the last entry; this follows the fixer agent's report)

**What I did:**
The Sonnet fixer agent reported S21.1 done in 6 commits (e43d9b8..2f8d5d6). It said it fixed H1, M1–M5 and L1–L3, added the README reason for L4, wrote a regression test per finding, and showed in scratch copies that each test fails with its fix reverted.

I validated it myself. The tree is clean, there is no stash, no hook process is left, and `npm run check` is green. I ran the reviewer's probes against the fixed code and read their output. Every finding now behaves as intended:
- a command run from inside `web/` is blocked;
- a one-file rule no longer reminds on every edit in its folder;
- the reminder and the block agree on `cd web && …`;
- a changed frontmatter takes effect;
- `@path` mentions count as paths;
- briefings rotate across sessions;
- the overflow line appears once.

I wrote the validation into the spec and closed S21, then started a Sonnet builder agent on S22 (evidence). It is still running.

**Files changed:** spec/21-recall-ranking.md, spec/22-evidence.md (not committed)

**Where it stands:** not finished: S21 is done; the S22 builder is running, then review, fixes and validation, then the local part of S23.
