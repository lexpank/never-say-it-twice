// PostToolUseFailure: only Bash is matched in hooks.json. See bash.ts.
import type { Handler } from "./io.ts";
import { bashFailed } from "./bash.ts";
import { withSweep } from "./post-tool.ts";

export const postToolUseFailure: Handler = (payload, root) =>
  payload.tool_name === "Bash" ? withSweep(bashFailed(payload, root) as Parameters<typeof withSweep>[0], payload, root, "PostToolUseFailure") : undefined;
