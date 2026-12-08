# Their TypeScript + MCP + SQLite proposal, and plan draft 2

**Their words:**

[pasted: a proposal to build the plugin as TypeScript MCP server + hooks with SQLite storage (better-sqlite3 or bun:sqlite, `.claude/memory.db`), and why that stack, about 12 lines]

**What I did:**

- I tested Node 26 directly at its nvm path. Built-in `node:sqlite` works with no flag (SQLite 3.54.1), and Node runs a `.ts` file directly.
- I went through the proposal point by point. TypeScript and the MCP server are fine. `better-sqlite3` is a risk: plugins don't get `npm install`, and it needs compiled native code. Bun isn't installed. Hooks don't need Node, since they can be any command. The "Markdown can't work, you need an event loop" argument mixes up two things: the hooks are what react to events, whatever format the store uses.
- I updated `spec/00-plan.md` to draft 2:
  - Q1 is decided as TypeScript on Node with an MCP server, with these constraints: no native dependencies, ship built JS, an `sh` wrapper that finds node, quiet exit if it's missing.
  - I added the MCP server as component J.
  - I rewrote Q3 as SQLite (`node:sqlite`) vs JSON, with trade-offs.
  - I added Q10 on the minimum Node version.

**Files changed:** `spec/00-plan.md` (gitignored)

**Where it stands:** waiting for them to choose the store format (SQLite or JSON) and the minimum Node version, plus the other open questions.
