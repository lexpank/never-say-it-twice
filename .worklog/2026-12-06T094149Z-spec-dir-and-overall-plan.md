# Made the spec folder and wrote a first draft of the plan

**Their words:**

1. Create a directory named spec (and add it to .gitignore since we won't be commiting it). 2. In spec/ create an overall plan. 3. Iterate on it together 4. When plan is finished - create tech specs for each step. 5. Review each spec together. 6. Implement each spec, with tests. 7. Review together.

**What I did:**

- I created `spec/` and a new `.gitignore` that ignores it, then ran `git status` to check that `spec/` doesn't show up.
- I checked which runtimes this machine has: python3 and jq are installed, node is not, and Claude Code is 2.1.337.
- I wrote `spec/00-plan.md`, a first draft covering the goal, design principles, architecture (hooks to components), a sketch of the rule data model, where files get written, build steps S1–S8 mapped to the six jobs, the testing approach, 9 open questions and the risks.
- I didn't write any plugin code yet. This is their step 2. Step 3 is iterating on the plan together.

**Files changed:** `.gitignore` (new), `spec/00-plan.md` (new, gitignored)

**Where it stands:** waiting for them to review the plan and answer the open questions in §8.
