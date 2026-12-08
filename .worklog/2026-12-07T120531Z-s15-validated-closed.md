**Their words:**
(none since the last entry; this follows the fixer agent's report)

**What I did:**
The Sonnet fixer agent reported T8 (all-or-nothing rule writes) and the review fixes N1–N11, P1–P3 plus the narrowed D1 done in 10 commits (7e7961b..f01d530), tests 466 → 475, pre-tool-use at 3,200 folders down from about 188 ms to 136 ms. I validated: `npm run check` green and `./check` with no FAIL. I ran the user's replacement scenario through the real tools with fresh random values. Four refused replacements left `rules.json` byte-identical, kept the old rule active and logged only ids. A valid replacement superseded correctly, and no value showed up in any file. I reran the reviewer's 7 probe tests. The leaks they still printed were the probe's own hand edit (a file the plugin rightly never rewrote), the documented depth-7 and symlink limits, and one real gap: `PIN=` short values didn't count under the narrowed D1. I fixed that myself (PIN, OTP, SALT, COOKIE, SIGNATURE and numbered names like KEY1 now count), added a test, updated the README, and committed it as S15.2 (5005958). I wrote the results into spec §11.

**Files changed:** solution/src/secrets/scrub.ts, solution/test/scrub.test.ts, solution/dist/nsit.mjs, README.md (committed); spec/15-secrets.md (not committed)

**Where it stands:** done. S15 is closed; nothing pushed. One known limit: the MCP server sees a `.env` in a brand-new deep folder only after up to 30 s.
