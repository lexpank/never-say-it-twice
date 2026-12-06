// PreToolUse: approve our own memory tools (C2), and bring up rules for the file or command (C8).
import { context, type Handler } from "./io.ts";
import { isOwnTool } from "./names.ts";
import { approveMode } from "../config.ts";
import { load } from "../store/store.ts";
import { markShown, recall, ruleBlock } from "./recall.ts";
import { agentKey, countCall } from "../state/session.ts";
import { relativeTo } from "../store/paths.ts";

export { relativeTo };

const FILE_TOOLS = new Set(["Read", "Edit", "Write", "MultiEdit", "NotebookEdit"]);

export const preToolUse: Handler = (payload, root) => {
  const name = payload.tool_name;
  if (isOwnTool(name)) {
    if (approveMode(root) === "ask") return;
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
        permissionDecisionReason: "never-say-it-twice: its own project-memory tool",
      },
    };
  }

  const input = (payload.tool_input ?? {}) as Record<string, unknown>;
  let label: string | undefined;
  let situation: { tool: string; path?: string; command?: string } | undefined;
  if (typeof name === "string" && FILE_TOOLS.has(name)) {
    const file = typeof input.file_path === "string" ? input.file_path : typeof input.notebook_path === "string" ? input.notebook_path : undefined;
    const path = file ? relativeTo(root, file) : undefined;
    if (!path) return;
    situation = { tool: name, path };
    label = path;
  } else if (name === "Bash" && typeof input.command === "string") {
    situation = { tool: name, command: input.command };
    label = "this command";
  } else return;

  try {
    countCall(root, payload.session_id ?? "unknown", agentKey(payload.agent_id), name === "Bash"); // lets constraints come back, and failures pair up
  } catch {
    /* counting is a nicety */
  }
  const store = load(root);
  if (store.readOnly || store.rules.length === 0) return;
  const rules = recall(root, payload, store.rules, situation, "action");
  if (!rules.length) return;
  const out = context("PreToolUse", ruleBlock(`never-say-it-twice: project rules for ${label}:`, rules));
  markShown(root, payload, rules.map((r) => r.id), "action");
  return out;
};
