**Their words:**
(none since the last entry; this follows the review agent's report)

**What I did:**
The fresh-context review agent reported on S17: tests green (503), the parallel race held (16 concurrent attempts, exactly one pass), forged ids and replays gave no pass. Confirmed findings: R1 (high) `remember`, which is auto-approved, can lower or supersede a blocking rule; R2 the approval prompt clips the command at 120 chars while the grant covers the whole command, and update_rule's change list can clip off `enforce`; R3 Claude can write the plugin's session file or rules.json and forge a grant. Low: R4–R6. It checked the "ask" contract against the Claude Code docs, but could not verify how "ask" behaves under bypassPermissions. I wrote the findings into `spec/17-approvals.md` §8 and started a Sonnet fixer on R1–R6; it is still running. I tried a live `claude -p --permission-mode bypassPermissions` run in a scratch project to settle the bypass question; the auto-mode safety check denied it ("Undermining Oversight"). I did not work around it, and wrote the test as a script the user can run themselves.

**Files changed:** spec/17-approvals.md (not committed); a test script in the scratchpad

**Where it stands:** not finished: fixer running; the live bypass check waits for the user if they want it.
