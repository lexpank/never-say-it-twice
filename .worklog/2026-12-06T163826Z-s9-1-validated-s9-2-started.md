**Their words:**

(none since the last entry: this turn started from the fix agent's report)

**What I did:**

- The Sonnet fix agent reported one commit (77e873b) fixing F1–F6, with 384 tests passing.
- I validated it myself: `npm run check` passes, and I re-ran the reviewer's failing inputs against the new code.
  - The inverted "don't forget / skip / without" lines now give no rule.
  - docker-compose no longer bans docker.
  - "No worries", "Try again" and "stop, let me think" no longer count as corrections; "I told you not to use npm" still does.
  - "Config files live in config/" is caught again.
- One false ban remains: "Never write tests in src/, put them in test/" bans every edit in src. I logged it as F8 in spec/09-improvements.md and started a Sonnet agent to fix it (S9.2). It is still running.

**Files changed:**

- spec/09-improvements.md (validation and F8)

**Where it stands:**

Not finished: waiting for the S9.2 fix, then my validation and a final review pass.
