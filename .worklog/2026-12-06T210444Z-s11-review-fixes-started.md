**Their words:**

(none since the last entry: this turn started from the S11 review agent's report)

**What I did:**

- The review agent reported 12 findings on S11, nearly all of which it said it verified by running mdRules/hits() and the hooks:
  - **high:** path rules now block `git add`/`git commit` of e.g. package-lock.json; the .env template bans .env.example; the sudo template fires on "don't need sudo for npm";
  - **medium:** force push drops the main qualifier; `main\b` matches main-hotfix; templates skip the "without" check; a flag after a subcommand widens the ban;
  - **low:** backtick forms have no end boundary; an old question can exempt a later "ok"; the memo key has no plugin version; a commit message is read as a path; bare .js/.py names count as commands.
- I wrote them as K1–K12 into spec/11-improvements.md §5 and started a Sonnet agent to fix them with failing tests first, in five grouped commits. It is still running.

**Files changed:**

- spec/11-improvements.md (review log)

**Where it stands:**

Not finished: waiting for the S11.1 fixes, then my validation. S13 still waits for their answers on Q1–Q6.
