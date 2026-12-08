**Their words:**
When this is done, make rule replacement all-or-nothing: in local fixture, `remember` rejected a synthetic secret-like replacement, then the old rule was marked "superceded", and pointing to a missing replacement ID. The tool changes old rows before the store drops the new one. Validate and sanitize the candidate and its matcher before commiting the replacement under existing lock. If the candidate is rejected, status, references and audit of the existing rules must stay unchanged. Add one regression spanning `remember`, `list_rules`, and the saved JSON. Losing a working instruction after a failed save directly undermines the curation job.

**What I did:**
I read the replacement path in `src/mcp/tools.ts` and `src/store/persist.ts` and confirmed the cause from the code: `remember` marks the old rules superseded inside the mutate callback, and `persist` refuses the new rule afterwards but still writes the old ones. I added the fix as T8 (section 8) to `spec/15-secrets.md`: validate the candidate and its matcher first under the lock, write nothing if any new or changed rule is refused, keep the audit log unchanged, apply the same to other multi-rule changes, and add the one regression test the user asked for. The S15 review agent is still running; T8 will go to the same fixer as the review findings.

**Files changed:** spec/15-secrets.md (not committed)

**Where it stands:** not finished: waiting for the review, then the fixer builds review fixes plus T8, then I validate.
