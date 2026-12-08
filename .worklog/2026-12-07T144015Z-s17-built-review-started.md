**Their words:**
(none since the last entry; this follows the builder agent's report)

**What I did:**
The Sonnet builder agent reported S17 done in 3 commits (6bbec56, 9b80045, ea8e3de): allow_once, forget and update_rule always ask; passes bound to the last denied action, activated by the approved call's tool_use_id, 5 minutes, consumed in one locked write; 10 new tests; old allow_once tests changed to go through PreToolUse and PostToolUse. It said `npm run check` is green and `./check` has no FAIL, and flagged that the "ask" contract was not tried in a live Claude Code session and that one SessionStart timing test failed once. I checked the tree is clean, no stash, and the commits are on main. I started a fresh-context review agent, also asked to check the "ask" hook contract against the Claude Code docs; it is still running.

**Files changed:** none by me

**Where it stands:** not finished: waiting for the review, then fixes and my own validation.
