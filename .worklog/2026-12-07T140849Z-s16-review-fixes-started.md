**Their words:**
(none since the last entry; this follows the review agent's report)

**What I did:**
The fresh-context review agent reported 7 confirmed findings on S16 (Q1–Q7) and 5 plausible ones (P1–P5), with `npm run check` and `./check` passing. The two high ones: `update_rule` rewording a rule to a positive one kept its derived forbidden form and still escalated to a block; and positive lines like "Not every change to src/ needs a test." still derived a path block. Others: the D2 migration lowered rules that do name a template or command; extra scans per override slow hooks; a secret in a rules file name was stored in `source.file`; a restored line resumed its old count; a Read rule also hit Bash writes. I wrote them into `spec/16-guardrails.md` §8. I chose to fix P1, P2, P3 and P5 too (P3: the source check becomes a per-checkout overlay so a branch switch can't retire a rule for the whole team) and left P4 documented. I started a Sonnet fixer agent on all of these; it is still running.

**Files changed:** spec/16-guardrails.md (not committed)

**Where it stands:** not finished: fixer running; then my own validation.
