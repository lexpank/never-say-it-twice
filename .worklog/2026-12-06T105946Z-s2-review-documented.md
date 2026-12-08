# S2 review findings written into the spec

**Their words:**

(no new message from them; this entry covers the S2 review agent finishing)

**What I did:**

- The fresh-context S2 review agent finished. It reported that it changed nothing in the repo and didn't run `claude`. Its findings: 1 critical, 6 important, 4 minor, plus suggestions and a list of things it found fine.
- I reproduced three of its findings with a small script:
  - Derived topics for a checkout rule include `src`, `leave` and `alone`.
  - Re-remembering a rule drops its command scope, and `update_rule` with secret-looking text deletes the rule.
  - `src/pages/checkout/**` doesn't match the folder `src/pages/checkout` itself.
- I added §15 to `spec/02-capture-recall.md` with every finding, its evidence, a suggested fix as a proposed "S2.1" fix pass, and what the reviewer found fine.
- I didn't change any code.

**Files changed:** `spec/02-capture-recall.md` (gitignored)

**Where it stands:** waiting for them: approve the S2.1 fix pass, and confirm the two changes from the S2 spec I made after the live test (turn-end check only for corrections; briefing includes all rules not tied to a folder).
