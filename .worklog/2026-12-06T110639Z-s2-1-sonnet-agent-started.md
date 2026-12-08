# S2.1 fix pass handed to a cheaper-model agent

**Their words:**

Please implement fixes with an agent running cheaper model to implement (to save tokens)

**What I did:**

- I started a general-purpose helper agent on the Sonnet model, in the background, to implement all 12 S2.1 fixes from spec §15. I wrote it a self-contained brief: exact behaviours, examples and the tests each fix needs.
- I set its limits: edit only `solution/`, no spec, log or README edits, `npm run check` green before each commit, commit code only with `git add solution`, never push, keep `./check`'s secret scan clean, and report back with fixes, tests, commits and anything it did differently.
- I took their request as approval of the S2.1 fix pass. They haven't said anything yet about the two post-live-test changes I asked them to confirm.
- The agent hasn't reported back yet, so I don't know what it has changed.

**Files changed:** none by me (besides this log entry)

**Where it stands:** waiting for the Sonnet agent to finish. Then I check its work (run the checks, read the diff), record the results in the spec, and report.
