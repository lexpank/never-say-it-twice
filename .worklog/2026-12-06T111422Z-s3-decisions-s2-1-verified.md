# S3 decisions recorded; S2.1 fixes verified

**Their words:**

1. Suggest 2. 10 3. per machine or commited - let used choose 4. every time 5. yes 6. sounds good enough for now

**What I did:**

- I recorded their six S3 answers in `spec/03-failure-learning.md` and marked it approved:
  - the plugin suggests lessons and Claude judges them;
  - the pairing window is 10 tool calls;
  - the failure log is per machine by default, with a `shareFailures` setting to commit it instead (env, project config or plugin option);
  - a lesson re-shows every time its failing command is about to run;
  - the plugin proposes the command pattern;
  - the ignore list stays as is.
- The Sonnet helper agent finished the S2.1 fix pass. It reported one commit, `af65af1`, with all 12 fixes, 185 tests passing, plugin validate passing, and `./check` failing only on README.
- I checked its work myself:
  - `npm run check` passes, with 185/185 tests and dist up to date;
  - my repro script now shows all four reproduced bugs fixed;
  - I read the main changed files.
- I added §15.1 to the S2 spec with the result, where the agent deviated from the brief, and what's still open.

**Files changed:** `spec/03-failure-learning.md`, `spec/02-capture-recall.md` (both gitignored). The helper agent changed the files under `solution/` in commit `af65af1`.

**Where it stands:** S2.1 is done and committed (not pushed). S3 is approved and ready to implement, waiting for them to say go (and whether to use the cheaper-model agent again).
