# S5 review documented; S5.1 fix agent started

**Their words:**

(no new message from them; this entry covers the S5 review agent finishing)

**What I did:**

- The fresh-context review agent reported on S5. It said it left the repo unchanged and used its own realistic CLAUDE.md fixtures in a temp folder.
  - 1 critical finding: many false conflict and duplicate hits, each with an imperative "delete/replace that line", which would delete valid lines once the person accepts them.
  - 8 important findings, including that the headline npm→pnpm case is missed for natural wordings, the edit note repeats old issues, the hint nags daily, and stale-path false positives.
  - 7 minor findings.
- I added §11 to `spec/05-curator.md`: the findings table with an S5.1 fix per row, and the principle "precision over recall".
- I started a Sonnet helper agent (with ponytail) to implement S5.1, with measurable targets on the reviewer's fixtures. It hasn't reported yet.
- I didn't reproduce the findings myself yet. I'll check them on the same fixtures when validating, plus a live run.

**Files changed:** `spec/05-curator.md` (gitignored)

**Where it stands:** the S5.1 fix agent is running; then my validation, then the S6 build.
