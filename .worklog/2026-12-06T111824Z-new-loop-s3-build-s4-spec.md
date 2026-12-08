# New per-step loop; S3 build started; S4 spec drafted

**Their words:**

Moving forward do the following: 1. Create next step 2. Prompt for decisions 3. Implement with an agent with cheaper model (using ponytail plugin). 4. perform automated review 5. Implement fixes. 6. Validate fixes. 7. Go to the next step

**What I did:**

- I updated my memory note `spec-driven-workflow.md` and its line in MEMORY.md with their new loop.
- S3 already had its spec and their decisions, so I went straight to step 3. I started a Sonnet helper agent in the background to implement S3 tasks T1–T8. Its brief tells it to invoke the `ponytail` skill first, change only `solution/`, keep `npm run check` passing, commit code only and never push. It hasn't reported back yet, so I don't know what it has done.
- Meanwhile I drafted `spec/04-lifecycle.md` (S4: expiry and stale rules), with 6 questions for them.

**Files changed:** `spec/04-lifecycle.md` (new, gitignored); my memory files.

**Where it stands:** the S3 implementation agent is running. Next come the automated review, the fixes and my validation. The S4 spec is waiting for their decisions (§9).
