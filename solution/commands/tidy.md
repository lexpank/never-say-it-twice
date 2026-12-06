---
description: Tidy CLAUDE.md and project memory (duplicates, contradictions, stale lines)
---
Call the `mcp__plugin_never-say-it-twice_memory__curate` tool. It lists numbered proposed changes to the project's CLAUDE.md files and to memory.

Then go through the list one change at a time. Apply each with the tool the item names: `Edit` for a CLAUDE.md line, or `update_rule`, `remember` or `forget` for memory. Make one call per change and wait for the user to accept it before the next, so each change is theirs to approve. Never batch edits, and never change a line the list does not name. Where an item says to ask the user which line holds, ask first. If the list says "Nothing to tidy", say so in one line.
