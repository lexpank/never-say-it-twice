// PostToolUseFailure: only Bash is matched in hooks.json. See bash.ts.
import type { Handler } from "./io.ts";
import { bashFailed } from "./bash.ts";
import { mergeOutputs, withSweep } from "./post-tool.ts";
import { recordViolations } from "../enforce/violations.ts";

export const postToolUseFailure: Handler = (payload, root) =>
  payload.tool_name === "Bash"
    ? mergeOutputs("PostToolUseFailure", withSweep(bashFailed(payload, root) as Parameters<typeof withSweep>[0], payload, root, "PostToolUseFailure"), recordViolations(root, payload, true))
    : undefined;
