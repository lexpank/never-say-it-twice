## Their words

After that, worth fixing:
1. "Next day" is contradicted on screen. The session C window title says "next day" and the highlight says "learned yesterday", but Claude Code's own clock shows 2:45 PM in session B and 2:46 PM in session C. Change both to "new session" and "learned last session". The narration already says "Next session".
2. Two highlight labels cover terminal text.
   - "learned yesterday" (around 0:73) hides "Running unit tests".
   - "asks you first" (around 1:42) hides "confirmation for this".

   Move the labels above the box, or into the side margin.
3. The "How it works" hook list leaves out PostToolUseFailure. This one is minor; that hook is what catches the failed make test.

## What I did

- A goal stop-hook pointed out three gaps; I acted on two of them:
  - **Manual block step:** I took out the hand-set block step. Session A now asks for the generated-file rule to be "a hard block", and Claude saves it in block mode through the plugin's `remember` tool (the plugin allows this when the user asks). I deleted `capture/set-block.mjs` and re-recorded all three sessions. The real block → allow_once flow still happens.
  - **Regex leak:** I fixed it in the plugin. `describeScope` now shows commands as `make test` instead of the internal wrapper regex. I added a test that fails without the fix, `npm run check` passes, and I committed it as 3b21818 (not pushed). The new footage shows "commands `make test`".
  - **Ignored `demo/`:** I left it alone. The root `.gitignore` gained a `demo/` line during this session that I did not write, so I treated it as their choice. `demo/` is not committed.
- I made their three fixes:
  - The session C titles now say "new session", and the label says "learned last session".
  - All highlight labels moved into a side margin between the terminal and the step list, with an arrow, so none covers terminal text.
  - PostToolUseFailure is now in the hook list.
- I checked the stills by eye, and a full `./build.sh` passes every check: 123.4 s, 1920x1080, 30 fps, yuv420p, decodes cleanly, 23/23 sentences in sync (worst 76 ms), no black or frozen stretches, no secrets.

## Files changed

- solution/src/recall/format.ts, solution/test/recall.test.ts, solution/dist/nsit.mjs (committed, 3b21818)
- demo/: capture/a-remember.json, capture/record-all.sh, capture/set-block.mjs (deleted), casts/* (re-recorded), src/Terminal.tsx, src/Video.tsx, src/Scenes.tsx, src/scenes.ts, src/script.json, README.md, output/final.mp4

## Where it stands

Done: demo/output/final.mp4 is rebuilt with all fixes and passes every check. `demo/` is still gitignored by their own uncommitted `.gitignore` line, so it is not in git unless they want it there.
