**Their words:**

(none: this turn started from the goal's Stop hook, which said escalation wasn't shown live after the final changes)

**What I did:**

- I ran a targeted live test myself: 3 `claude -p` turns on sonnet with try-plugin's isolation flags, in a scratch project with CLAUDE.md "- Use pnpm, never npm." and a README telling it to `npm install`. The prompts never named npm.
  - Turn 1: Claude ran npm; reminder; violation 1 recorded in stats.json. My parser missed the ⚠ at first because json.dumps escaped the emoji; I fixed the parser.
  - Turn 2: sticky reminder and "⛔ now blocking".
  - Turn 3: "Blocked by a project rule", and Claude offered allow_once only with confirmation.
- rules.json was valid with the md rule stored as block.
- I recorded this in spec/09-improvements.md and deleted the scratch project.

**Files changed:**

- spec/09-improvements.md (live escalation result)

**Where it stands:**

Done: warning → block → deny is now shown live on the final code (after S9.5). Nothing pushed.
