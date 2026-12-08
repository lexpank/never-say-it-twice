**Their words:**
(none since the last entry; this follows the fixer agent's report)

**What I did:**
The Sonnet fixer agent reported S22.1 done in 7 commits (cde3418..f281ba6). It said:
- H1: the check text is regenerated from the rules and only an identical file runs;
- the planted hash is ignored;
- H2, M1–M3 and L1–L8 are fixed;
- each new test fails with its fix reverted.

I validated it myself. The tree is clean, there is no stash and no leftover process, and `npm run check` is green. I reran the reviewer's probes on the fixed code and read their output:
- the planted-hash attack no longer runs anything;
- the force-push proof leaves `.git` unchanged;
- one success after two failures keeps probation;
- `remember` keeps probation;
- "yes, always use npm" confirms nothing;
- no secret is stored;
- a final deny is counted;
- both rules sharing a hook are proven.

One part of L4 remains open: in hook order, a real parallel call looks the same as a retry after the deny.

I wrote the validation into the spec and closed S22. Then I started a Sonnet agent on the local part of S23: slug, validate, paths with spaces, real payloads, command names, minimum CLI version, and a scripted end-to-end run plus `./check`. It is not doing the push, version bump or work-log commit. It is still running.

**Files changed:** spec/22-evidence.md, spec/23-release.md (not committed)

**Where it stands:** not finished: S22 is done; the S23 local checks are running. Push, version bump and committing `.worklog/` wait for them.
