**Their words:**
ok, proceed with a next task

(Answers to my questions: S21 path detection "Backticked or exists (Recommended)"; S21 overflow "Yes, stay unseen (Recommended)"; S22 confirmation "Also a 'yes' reply"; S22 running checks "Only its own file (Recommended)".)

**What I did:**
I asked two decisions for S21 (recall ranking) and wrote the answers into `spec/21-recall-ranking.md`, aligning the design text with them. I started a Sonnet builder agent on S21; it is still running. While it runs, I asked two decisions for S22 (evidence) and wrote them into `spec/22-evidence.md`: an affirming reply counts as confirmation only right after that rule was shown and when it clearly refers to it, and a `backed_by` check is only run if it still matches the generated file's hash.

**Files changed:** spec/21-recall-ranking.md, spec/22-evidence.md (not committed)

**Where it stands:** not finished: the S21 builder is running; then review, fixes and my own validation, then S22.
