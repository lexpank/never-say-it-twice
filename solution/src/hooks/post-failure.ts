// PostToolUseFailure: only Bash is matched in hooks.json. See bash.ts.
import type { Handler } from "./io.ts";
import { bashFailed } from "./bash.ts";

export const postToolUseFailure: Handler = (payload, root) => (payload.tool_name === "Bash" ? bashFailed(payload, root) : undefined);
