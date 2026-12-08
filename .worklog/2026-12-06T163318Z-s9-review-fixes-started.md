**Their words:**

(none since the last entry: this turn started from the review agent's report)

**What I did:**

- The review agent reported six findings, all of which it said it verified with hook runs. The three high ones:
  - CLAUDE.md "do X" lines (e.g. "don't forget to run `pnpm lint`") are inverted into bans that block the whole program;
  - `forget` doesn't stick for CLAUDE.md-derived rules;
  - user-correction counting fires on ordinary replies ("No worries", "Try again") and on allowed actions.
- I wrote the findings and fixes into spec/09-improvements.md §4 as S9.1.
- I started a Sonnet agent to implement F1–F6, with a failing test first for F1 and F3, and commits per finding. It is still running.

**Files changed:**

- spec/09-improvements.md (review log)

**Where it stands:**

Not finished: waiting for the fix agent, then my validation, then possibly another review round.
