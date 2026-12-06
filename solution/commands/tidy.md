---
description: Tidy CLAUDE.md and project memory (duplicates, contradictions, stale lines)
---
Call the `mcp__plugin_never-say-it-twice_memory__curate` tool. It lists numbered proposed changes to the project's CLAUDE.md files and to memory.

Then go through the list one change at a time. Apply each with the tool the item names: `Edit` for a CLAUDE.md line (use the quoted text, exactly as shown, as `old_string`; match by that text, not by line number, which moves as lines are deleted), or `update_rule`, `remember` or `forget` for memory. Make one call per change and wait for the user to accept it before the next, so each change is theirs to approve. Never batch edits, and never change a line the list does not name. Where an item says "may contradict" or to ask the user which line holds, ask first: the plugin only compares words, so check that the two really clash. If the list ends with rules a check could enforce outside Claude, you may offer `propose_check` for those rules (by id, one at a time); apply it only if the user says yes. If the list says "Nothing to tidy", say so in one line.
