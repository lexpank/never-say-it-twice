# S5.1 validated; the live run found a job 1 / job 5 clash; S5.2 agent started

**Their words:**

(no new message from them; this entry covers the S5.1 fix agent finishing and my validation)

**What I did:**

- The Sonnet agent reported S5.1 in commit `a44d211`: 348 tests, zero false issues on the realistic Next.js fixture, and every pnpm wording caught once on the right line.
- I validated it myself:
  - `npm run check` is green, with 348/348 tests;
  - a live `claude -p` run in a temp repo with that fixture as CLAUDE.md, where the user said "we switched to pnpm, npm breaks the workspace".
- Live result: Claude replaced the npm line in CLAUDE.md in place (job 5 OK), but deliberately didn't save to memory, so who/when/why were lost (job 1). The prompt nudge didn't fire either.
- I wrote this up as §11.1 in `spec/05-curator.md` with the S5.2 fix:
  - more phrases;
  - "remember even when editing CLAUDE.md" in the instructions;
  - a memory rule that duplicates a CLAUDE.md line is kept as the record and isn't briefed twice;
  - a note after a CLAUDE.md line replacement.
- I started a Sonnet agent (with ponytail) on S5.2. It hasn't reported yet.

**Files changed:** `spec/05-curator.md` (gitignored)

**Where it stands:** the S5.2 agent is running; then a live re-run, then the S6 build.
