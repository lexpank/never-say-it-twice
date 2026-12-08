**Their words:**
[pasted: an external review finding about secrets surviving into the plugin's persisted files (short .env values, scan depth, dotenv parsing, field exemptions in invalid records, stats/cache writers relying on callers, clipping before redaction, output, README claims, ./check limits), about 1 paragraph]

(Answers to my four questions: D1 "Every value 4+ chars"; D2 "Refuse, name the var (Recommended)"; D3 "Don't store it (Recommended)"; D4 "Scrubbed cmd; stats=family (Recommended)".)

**What I did:**
I read the scrubber and every file writer in `solution/src`, and reproduced the finding in a scratch project: a 6-char root `.env` value and a 4-char value two folders down were saved verbatim in `rules.json` (one twice, also in a derived scope field) and in `RULES.md`. I found the stats writer stores `action` unscrubbed and the failure key line is clipped before scrubbing. I wrote the S15 spec (`spec/15-secrets.md`) with root causes C1–C9, a per-data-type persistence policy, tasks T1–T7 and four decisions, asked the user, and recorded their answers (kept a small harmless-word list exempt under D1, noted in the spec). I started a Sonnet helper agent to build T1–T7 with commits; it is still running, and I don't know its results yet.

**Files changed:** spec/15-secrets.md (new; not committed, per the repo rules)

**Where it stands:** not finished: the builder agent is running; then review, fixes and my own validation.
