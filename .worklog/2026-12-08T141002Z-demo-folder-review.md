**Their words:**
check out @demo/ and let me know if I should instruct another claude to change anything?

**What I did:**
I read demo/README.md, build.sh, the capture configs, the narration script, the recorded RULES-after.md and the git state, and looked at the validation frames in demo/output/frames/. I changed nothing. I found these:
- demo/ is gitignored by the uncommitted line in .gitignore, but the README says the casts and final.mp4 are committed.
- The "next day" window title and the "learned yesterday" label don't match the on-screen clock (2:45 PM, then 2:46 PM).
- Two highlight labels cover terminal text.
- The 📌 confirmation shows the raw regex. That is a plugin bug in solution/src/recall/format.ts:15, mine to fix, not the demo's.
- The hook chips leave out PostToolUseFailure.
I sent them a list of changes for the other Claude.

**Files changed:** none

**Where it stands:** waiting for them: they decide whether to pass the demo changes on, and whether I should fix the 📌 regex display in the plugin.
