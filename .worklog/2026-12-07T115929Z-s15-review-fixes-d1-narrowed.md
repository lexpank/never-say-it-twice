**Their words:**
(No new message. Their answer to my question about D1: "Narrow by name (Recommended)".)

**What I did:**
The fresh-context review agent reported 11 confirmed findings (N1–N11) and 3 plausible ones (P1–P3) on the S15 work. In short: composite `.env` values (URL passwords, JSON) leak; parser gaps; short values missed after `\n` or `%3D`; object keys not scrubbed; the refused-replacement bug the user reported (N5 = T8); status changes refused; D1 false positives that also break regex matchers and dates; hook latency; weak e2e output test; README overclaims; clip-before-scrub spots. I wrote them into `spec/15-secrets.md` §9. I started a Sonnet fixer agent on T8 plus all the findings, except the D1 scope question, which I asked the user. They chose to narrow D1 by variable name. I recorded that in spec §10 and sent it to the fixer. The fixer is still running, and I don't know its results yet.

**Files changed:** spec/15-secrets.md (not committed)

**Where it stands:** not finished: the fixer is running; then I validate, including the user's replacement scenario.
