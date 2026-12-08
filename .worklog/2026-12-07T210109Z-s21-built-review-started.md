**Their words:**
(none since the last entry; this follows the builder agent's report)

**What I did:**
The Sonnet builder agent reported S21 done in 2 commits (50b87ca, 7f12464), each after a green check:
- a named path now limits topic recall for path-scoped rules;
- matches are ranked by tier;
- one renderer serves the briefing, prompt recall and PreToolUse recall, and only renders whole entries;
- only rendered rules are marked seen, and an overflow line names the rest;
- `.claude/rules/*.md` with `paths:` now scopes md rules for reminders and guardrails;
- the README documents the supported subset;
- there are 7 new tests, and it says each failed with its fix reverted in a scratch copy.

It reported that it did not do two things: CLAUDE.local.md is not read, and a new session can't bring back left-out rules (only resume does). Both differ from the spec.

I checked that the tree is clean, there is no stash, and the commits are on main. I started a fresh-context review agent and asked it to judge those deviations too. It is still running.

**Files changed:** none by me

**Where it stands:** not finished: waiting for the review, then fixes and my own validation.
