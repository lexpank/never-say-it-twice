# S1 review findings written into the spec

**Their words:**

(no new message from them; this entry covers the review agent finishing)

**What I did:**

- The fresh-context review agent finished. It reported that it changed nothing in the repo and put its scratch scripts in my scratchpad. It found 5 important issues, 6 minor ones and some simplifications, and a list of things it checked and found fine.
- I reproduced 4 of its findings myself with small scripts:
  - Scrubbing twice grows the redaction text on every write.
  - A top-level-array `rules.json` gets wiped.
  - `SECRET_KEY = '…'` survives.
  - `src/legacy/OldCheckoutV1Component.jsx` is turned into `[secret removed].jsx`.
- I added §13 to `spec/01-foundation.md` with every finding: severity, place, what's wrong, a suggested fix as a proposed "S1.1" fix pass, and what the reviewer found fine.
- I didn't change any code. The fixes wait for their go-ahead.

**Files changed:** `spec/01-foundation.md` (gitignored)

**Where it stands:** waiting for them: approve the S1.1 fix pass, and review the S2 spec draft (7 questions in §13 of `spec/02-capture-recall.md`).
