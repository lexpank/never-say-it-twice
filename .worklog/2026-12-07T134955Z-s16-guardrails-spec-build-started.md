**Their words:**
next stop: keep guardrails tied to their exact source and action. a prompted markdown rule still denied a harmless fixture command after its source line was replaces with the opposite instruction. an ordinary positive constraint scoped to `docs/**` also matched an edit as a violation, and an explicit grep block was accepted even though the grep hook only recalls. keep markdown promotion as an override tied to the current source identity and revalidate it on use. separate reminder scope from a forbidden action. require an explicit of confidently derived negative predicate before counting breaks, and have one table of supported enforcement actions used by validation, PreToolUse and the docs. test source deletion, replacement and movement, valid edits under positive guidance, and rejection of unsupported hard rules. this preserves the useful two-break escalation while reducing the chance a judge gets stuck

(Answers to my three questions: D1 "Exact text hash (Recommended)"; D2 "Re-read once (Recommended)"; D3 "Yes, Read counts (Recommended)".)

**What I did:**
I read the CLAUDE.md-rule code (`enforce/mdrules.ts`), the matcher (`enforce/match.ts`), escalation (`enforce/violations.ts`), PreToolUse and the enforce validation in `mcp/tools.ts`, and confirmed all three causes from the code: escalation copies the CLAUDE.md rule into rules.json with no source tie; `matchOf` treats any constraint with a path scope as forbidden edits; `needMatch` accepts any non-Bash tool although Grep/Glob only recall. I wrote `spec/16-guardrails.md` (one enforcement-action table, scope vs forbidden action, source-tied override, tests), asked three decisions, recorded the answers, and started a Sonnet builder agent on T1–T4. It is still running; I don't know its results yet.

**Files changed:** spec/16-guardrails.md (new; not committed)

**Where it stands:** not finished: builder running; then review, fixes and my own validation.
