---
description: List the rules this project remembers
argument-hint: "[score | words or a path to filter by]"
---
If this argument is exactly `score`: call `mcp__plugin_never-say-it-twice_memory__list_rules` with view `score` and print the result exactly as it is, with no commentary. Otherwise:

Call the `mcp__plugin_never-say-it-twice_memory__list_rules` tool with status `all`. If this filter was given, pass it as `path` when it looks like a file path, otherwise as `query`: $ARGUMENTS

Show the result in three groups, with the lines as they are and no other commentary:
- **Active**: lines with no status label.
- **Stale** (they point at something that no longer exists; say that Claude can update or forget them): lines labelled `stale`.
- **Expired** (their condition was met): lines labelled `expired`, with the reason that follows.

Leave out `retired` and `superseded` lines. Skip a group that is empty.
