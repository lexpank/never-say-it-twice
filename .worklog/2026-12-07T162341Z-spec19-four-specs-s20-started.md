**Their words:**
Great. Please find next steps in @spec/19-further-steps.md

(`spec/19-further-steps.md` was attached: [pasted: the user's list of four further improvements — release and submission checks, PreToolUse hot-path budget, scoped recall ranking and delivery accounting, honest evidence and learned-rule promotion — about 7 lines].)

(Answers to my four questions: order "Code first, release last (Recommended)"; public slug "lexpank/never-say-it-twice"; release actions "ignore those for now - there was no release"; S20 regex "Safe regex subset (Recommended)".)

**What I did:**
I gathered facts for the release item: origin is `lexpank/never-say-it-twice` but the README installs from `…-starter`; `main` is 48 commits ahead of origin; plugin version 0.1.0; the auto-approve setting's description is outdated since S17; the CLAUDE.md work-log section is unchanged since the starter commit; `gh` is not installed. I located the hot-path writes, the briefing cap and seen marking, the save counting and the `backed_by` check in the code. I wrote four specs: `spec/20-hot-path.md`, `spec/21-recall-ranking.md`, `spec/22-evidence.md`, `spec/23-release.md`, asked four decisions and recorded the answers (S23 skips push, work-log commit and version bump for now). I started a Sonnet builder agent on S20; it is still running.

**Files changed:** spec/20-hot-path.md, spec/21-recall-ranking.md, spec/22-evidence.md, spec/23-release.md (new; not committed)

**Where it stands:** not finished: S20 builder running; then review, fixes, validation, then S21, S22 and the local part of S23.
