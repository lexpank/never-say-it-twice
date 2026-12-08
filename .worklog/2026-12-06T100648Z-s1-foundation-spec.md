# Checked the hook/plugin docs, wrote the S1 foundation spec

**Their words:**

sure

**What I did:**

- I read the Claude Code hooks reference and plugin manifest reference on code.claude.com and confirmed what the spec relies on:
  - There's a separate `PostToolUseFailure` event, with an `error` field.
  - `additionalContext` works on every event we plan to use.
  - A PreToolUse hook can deny with `permissionDecision: "deny"`.
  - The Stop hook gets `stop_hook_active` and can make Claude continue.
  - PostToolUse hooks run concurrently, so store writes need a lock.
  - Plugins get `CLAUDE_PLUGIN_ROOT`, `CLAUDE_PLUGIN_DATA` and `CLAUDE_PROJECT_DIR`.
  - A `bin/` folder is special and claude.ai refuses plugins with one, so we avoid that name.
- I checked that npm 11.21.3 comes with their nvm node.
- I wrote `spec/01-foundation.md`, covering:
  - which facts are verified and which are still to test,
  - the plugin layout (one bundled `dist/nsit.mjs`, committed),
  - the `sh` launcher that finds node,
  - the build (esbuild, `node --test`, no runtime deps),
  - the store (files, rule shape, locked writes that replace the whole file in one step),
  - the secret scrubber (four detectors, the reject rule, the tests),
  - hook plumbing that never breaks the session,
  - a hand-written minimal MCP server with `list_rules`,
  - tasks T1–T9 and 4 review questions.
- I didn't write any code yet. The spec needs their review first.

**Files changed:** `spec/01-foundation.md` (new, gitignored); this log entry (committed)

**Where it stands:** waiting for their review of the S1 spec and answers to its 4 questions in §11.
