**Their words:**
(none since the last entry; this follows the review agent's report)

**What I did:**
The fresh-context review agent reported on S21 with probes. Checks were green twice. It verified as OK: seen means shown, the cap, the ranking, secrets and the hot path.

It found:
- **H1:** a path-scoped CLAUDE.md block can be escaped by working from inside the folder (cwd `web/` plus `npm install`).
- **M1:** a path line takes the whole frontmatter scope, and the test hid this.
- **M2:** the reminder and the block disagree on `cd web && …`.
- **M3:** a stored md rule keeps a stale scope after its frontmatter changes.
- **M4:** `@path` mentions and absolute paths are not recognised.
- **M5:** a new session never brings back rules that were left out.
- **L1:** the overflow line repeats on every call after the cap.
- **L2:** blocks reach across shell segments.
- **L3:** `paths:` parsing gaps (braces, comments, empty list).
- **L4:** CLAUDE.local.md is not read.
- **L5:** minor path-detection notes.

I wrote the findings into the spec. For L4 I decided to keep CLAUDE.local.md out, and changed the spec to match. It is personal and gitignored, while promoted md rules go into the committed `rules.json`, so reading it could leak personal instructions into the repo. I started a Sonnet fixer agent on H1, M1–M5, L1–L3 and the README reason for L4. It is still running.

**Files changed:** spec/21-recall-ranking.md (not committed)

**Where it stands:** not finished: the fixer is running; then my own validation, then S22.
