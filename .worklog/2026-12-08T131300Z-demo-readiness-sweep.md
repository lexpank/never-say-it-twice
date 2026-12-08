**Their words:**
/goal Okay, now, make a full sweep and check if we are ready to work on demo video

**What I did:**
I did the sweep myself, with no helper agents. I built two throwaway sample projects in the scratchpad, with spaces in their paths. I ran about 25 live headless `claude -p` sessions with the same flags as `./try-plugin`, in default permission mode.

All six jobs and secret handling work live:
- remember, with the CLAUDE.md contradiction named;
- briefing and refusing npm;
- path scope;
- expiry after a branch merge;
- a lesson from `npm test` → `npm run test:unit` that is applied in the next session;
- a hand-set block that denies an edit and leads to the allow_once prompt;
- a `.env` token kept out of every file.

I found and fixed 6 problems, each with a test that fails without its fix, in 6 local commits (fe6ee6b..56bd667):
- command patterns displayed as `npms+(…)`;
- usage errors not counted as how-to errors;
- Claude's `; echo "exit: $?"` hiding failures;
- a grep listing of the plugin's own failure log recorded as a failure, because `cd` was blamed;
- lessons quoting the `cd`/`ls` steps;
- a lesson pattern showing as the wrapper regex.

`npm run check` exits 0, and `./check` shows no FAIL and 1 WARN (`.worklog/` not committed).

Caveat for the video: the two-break escalation is hard to trigger live, because Claude kept the rules in 10 tries and breaks the user asks for don't count by design.

I noticed that `origin/main` was pushed up to 659171a (the reflog says "update by push"); I did not push. I wrote the results, the caveats and a suggested demo script into `spec/24-demo-readiness.md`.

**Files changed:** solution/src/recall/format.ts, solution/src/hooks/bash.ts, solution/src/learn/command.ts, solution/test/recall.test.ts, solution/test/hooks.s3.test.ts, solution/test/learn.command.test.ts, solution/dist/nsit.mjs (committed); spec/24-demo-readiness.md (not committed)

**Where it stands:** done: ready to work on the demo video. The 6 sweep commits are local and not pushed; `.worklog/` is not committed.
