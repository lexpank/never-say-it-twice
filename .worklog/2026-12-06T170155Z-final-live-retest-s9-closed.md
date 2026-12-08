**Their words:**

(none since the last entry: this turn started from the live re-test agent's report)

**What I did:**

- The Sonnet tester agent reported 8 live `claude -p` runs with try-plugin isolation, five of six scenarios passing outright:
  - capture with who/when/why;
  - the CLAUDE.md npm rule reminded, and not counted when the user named npm;
  - "yes, go ahead" on src/legacy not counted;
  - no noise on an ordinary task;
  - clean memory files.
- Scenario 2's escalation couldn't be shown because Claude obeyed the deploy rule every time. It found no bugs needing a fix, only a low-impact anchor wrinkle.
- I recorded the result in spec/09-improvements.md and closed S9: 16 code commits since f1b1a0c, 395 tests, ./check with no FAIL. Escalation itself was shown live in the earlier run and with hooks after S9.4.

**Files changed:**

- spec/09-improvements.md (final live re-test, S9 closed)

**Where it stands:**

Done for this goal. Nothing pushed. Not built: back a rule with a check, broader fail→fix pairing (optional extensions).
