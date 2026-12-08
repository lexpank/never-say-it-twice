# README reviewed, corrected and committed

**Their words:**

(no new message from them; this entry covers the README agent finishing)

**What I did:**

- The Sonnet agent drafted README.md (146 lines). It listed the facts it couldn't verify.
- I reviewed the whole draft myself and corrected four things:
  - removed a first-person note of doubt about the install form;
  - `lifecycle.json` holds only the stale overlay and branch tips (expiries go to rules.json);
  - removed the "sweep cache", which no longer exists;
  - "asked at install" became "userConfig".
- I listed the git subcommands the code really runs, by grepping the code, and put that list in the Network section.
- `./check`: no FAIL; only the WARN for the uncommitted `.worklog/`, which they chose to skip for now.
- I committed README.md alone. Not pushed: they push themselves.

**Files changed:** `README.md` (committed)

**Where it stands:** the hand-in is ready apart from what they deferred (the demo video, S8 extensions, committing `.worklog/`) and their push.
