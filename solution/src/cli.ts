// Single entry point: `nsit hook <event>` or `nsit mcp`.
import { runHook, type Handler } from "./hooks/io.ts";
import { sessionStart } from "./hooks/session-start.ts";
import { serve } from "./mcp/server.ts";

const HOOKS: Record<string, Handler> = {
  "session-start": sessionStart,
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
