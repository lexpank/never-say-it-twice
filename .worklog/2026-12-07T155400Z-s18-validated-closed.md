**Their words:**
(none since the last entry; this follows the fixer agent's report)

**What I did:**
The Sonnet fixer agent reported X1–X10 and the nit fixed in 7 commits (b269c6f..fea90ce) with 8 new tests, check green before each commit, and a 17 ms sweep on a repo with 2,000 tracked and 20,000 ignored files. I validated at HEAD: tree clean, no stash, `npm run check` green, `./check` no FAIL. I reran the reviewer's three probe files: all cases now stay active or unknown (symlinks, ignored files, submodules, sparse checkout, non-ASCII names, `../` paths, unreadable parents), `merged: true` with other changes is refused with nothing written, and a reactivation raced with a sweep stays. The fixer had not checked that its tests catch the bugs, so I did it on a scratch copy: reverting `-z` fails the X4 test, removing the merged-only refusal fails the X1 test. One probe case still expires: a hand-edited absolute glob like `/etc/*.conf` is read as project-relative; MCP input refuses those, so I accepted it and noted it in spec §9.

**Files changed:** spec/18-expiry.md (not committed)

**Where it stands:** done. S18 is closed; nothing pushed.
