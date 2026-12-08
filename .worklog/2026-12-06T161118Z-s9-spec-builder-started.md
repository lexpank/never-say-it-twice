**Their words:**

/goal Based on review create a technical specification of improvements (ignore demo and work log). Then fire an agent with cheap model for building. Fire up another agent for review and cheap agent to implement changes. Commit changes regularly so we have a nice history of changes. Iterate until we have a great functional plugin.

**What I did:**

- I read my saved workflow notes (commit code only, never push; spec → cheap agent builds → review → fixes → validate).
- I read the CLAUDE.md parser, the recall code and the schema, and wrote spec/09-improvements.md with tasks T1–T9:
  - block on the 2nd break;
  - absolute rules start at block;
  - CLAUDE.md lines as virtual rules for enforcement;
  - user corrections count as breaks;
  - capture precision;
  - shorter injected text;
  - folder rules on Glob/Grep;
  - repeated-failure hints;
  - README updates.
- Since the goal said not to stop for questions, I made the design decisions myself and marked them as overridable in §1.
- I started a Sonnet helper agent to build T1–T9, with one commit per task (code only, no push). It is still running; I don't know its results yet.

**Files changed:**

- spec/09-improvements.md (new)

**Where it stands:**

Not finished: the builder agent is running. Next: review agent, fix agent, my own validation.
