**Their words:**
now, please also fix wildcard expiry and guard against old sweep results. deleting the only tracked file under a wildcard left the rule active because `git ls-files -co` still reports the index entry. check candidate existence in the working tree. a bounded or unreadable walk should yield an unknown result of absence is inconclusive. the sweep also computes expiry outside the lock and already rechecks ID and active status under it. a concurrent edit can change the expiry while leaving those fields intact. compare the evaluated expiry specification to the current one before commiting, and cover a deleted tracked file, inconclusive enumeration and an edit racing with a sweep. add a path for confirming ambiguous merges without silently lifting a freeze

(Answer to my question: D1 "update_rule merged: true (Recommended)".)

**What I did:**
I read the lifecycle sweep (`src/lifecycle/sweep.ts`, `git.ts`) and confirmed from the code: wildcard checks use `git ls-files -co`, which still lists a deleted tracked file; the no-git walk stops at depth 6 / 20,000 files and skips unreadable folders but reports the list as complete; under the lock the sweep rechecks only status; and ambiguous merges only produce a note suggesting retire or `expires: null`. I wrote `spec/18-expiry.md` (working-tree existence, incomplete enumeration means unknown, commit only if the evaluated expiry/anchors equal the current ones, and `update_rule merged: true` as an approval-gated confirmation with `expires: null` refused on an ambiguous freeze), asked one decision, recorded it, and started a Sonnet builder agent. It is still running.

**Files changed:** spec/18-expiry.md (new; not committed)

**Where it stands:** not finished: builder running; then review, fixes and my own validation.
