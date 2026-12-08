**Their words:**
is README.md up to date?

**What I did:**
I read the whole README and checked its claims against the code. It was mostly current. I fixed four small gaps and committed them as 76add21:
- The 📌 example now matches the real remember line.
- The Network section now lists every local process the plugin starts: git `config`, `check-ignore`, `commit-tree`, the generated pre-push hook and `node -e` for the install-script check.
- The Development section says `check` also runs the end-to-end script.
- A License section points to the new LICENSE file.

`./check` showed no FAIL, with 1 WARN for the uncommitted work log entries. I didn't push, and I didn't commit the work log entries.

**Files changed:** README.md

**Where it stands:** waiting for them: 76add21 needs pushing before they submit.
