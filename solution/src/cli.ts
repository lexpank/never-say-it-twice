// Single entry point: `nsit hook <event>` or `nsit mcp`.
import { runHook, type Handler } from "./hooks/io.ts";
import { sessionStart } from "./hooks/session-start.ts";
import { userPromptSubmit } from "./hooks/prompt.ts";
import { preToolUse } from "./hooks/pre-tool.ts";
import { postToolUse } from "./hooks/post-tool.ts";
import { postToolUseFailure } from "./hooks/post-failure.ts";
import { stop } from "./hooks/stop.ts";
import { serve } from "./mcp/server.ts";

const HOOKS: Record<string, Handler> = {
  "session-start": sessionStart,
  "user-prompt-submit": userPromptSubmit,
  "pre-tool-use": preToolUse,
  "post-tool-use": postToolUse,
  "post-tool-use-failure": postToolUseFailure,
  stop,
};

const [cmd, arg] = process.argv.slice(2);

if (cmd === "mcp") {
  serve();
} else if (cmd === "hook" && arg && HOOKS[arg]) {
  void runHook(HOOKS[arg]);
} else {
  // Unknown subcommand from a hooks.json newer or older than this build: do nothing, never break the session.
  process.exit(0);
}
