**Their words:**
good. next improvement: require a real approval for one-time exceptions. the default own-tool hook auto-allows `allow_once`. the server accepts model-written reason and the `PostToolUse` records grant after a successful tool call. the grant is scoped to the rule session, and `PreToolUse` reads it before taking the lock to delete it. two parallel calls can both read the same grant, and the catch path can ryturn a pass even when deletion fails. put exception creation and other destrctive or policy-changing tools behind explicit user approval. bind a grant to selected action with a short lifetime and check-and-consume it under one lock before returning the pass. on connection, retain the deny. test auto mode, a declined approval, two parallel attempts against one grant, and different action under the same rule. adjust existing tests that currently assert auto-approval of `allow_once`

(Answers to my three questions: D1 "allow_once, forget, update_rule (Recommended)"; D2 "5 minutes (Recommended)"; D3 "Last denied action (Recommended)".)

**What I did:**
I read the own-tool approval in PreToolUse, the `allow_once` tool, its PostToolUse hook, `denyReason` and the tests that use `allow_once`, and confirmed the race from the code: the grant is read without the lock, deleted in a separate locked call, and the catch still returns the pass. I wrote `spec/17-approvals.md` (an "ask" gate for the risky tools whatever the auto setting, grants bound to the last denied action with a 5-minute life, activated only by the PostToolUse of the approved call, check-and-consume in one locked write, deny on contention, and the tests asked for). I read "on connection, retain the deny" as "on contention" and noted that in the spec. I asked three decisions, recorded the answers, and started a Sonnet builder agent; it is still running.

**Files changed:** spec/17-approvals.md (new; not committed)

**Where it stands:** not finished: builder running; then review, fixes and my own validation.
