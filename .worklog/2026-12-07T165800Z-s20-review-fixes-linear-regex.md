**Their words:**
(No new message. Their answer to my question about the regex engine: "V8 linear engine (Recommended)".)

**What I did:**
The fresh-context review agent reported on S20 (checks green 3×, S17 race held 10×24). Confirmed: H1 the 8 KB cap lets a blocked command through behind padding; H2 the safe-regex subset does not prevent catastrophic backtracking (e.g. `(?:\w\w?)+$` 40 s on 41 chars, a realistic push pattern stalled PreToolUse 7.3 s); H3 the 1.2 s lock deadline is not shared (curate cache, failure log, store keep fixed waits; PreToolUse about 2 s); H4 recall and the prompt hook run patterns on untruncated input (4.5 s on 200 KB); M1 the bench gives each parallel agent its own session and has no block rule; M2 showings now counted only in PostToolUse; M3 one lost write drops all of a call's records; L1–L3 smaller. It found that most hook time is node start, bundle load and forks in run.sh, and suggested two cheap wins (~20 ms). I wrote the findings into `spec/20-hot-path.md`, started a Sonnet fixer on everything except H2, and checked that this Node 26 has V8's linear regex engine (`l` flag: 0 ms on 5,000 chars; it refuses backreferences and lookarounds). I asked the user how to match patterns; they chose the linear engine. I recorded it in the spec and sent the instructions to the fixer, which is still running.

**Files changed:** spec/20-hot-path.md (not committed)

**Where it stands:** not finished: fixer running (review fixes, then H2); then my own validation.
