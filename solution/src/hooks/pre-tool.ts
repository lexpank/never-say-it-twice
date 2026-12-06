// PreToolUse: approve our own memory tools (C2), and bring up rules for the file or command (C8).
import { context, type Handler } from "./io.ts";
import { isOwnTool } from "./names.ts";
import { approveMode } from "../config.ts";
import type { Rule } from "../store/schema.ts";
import { load } from "../store/store.ts";
import { markShown, recall, ruleBlock } from "./recall.ts";
import { agentKey, countCall } from "../state/session.ts";
import { relativeTo } from "../store/paths.ts";
import { allowOnce, denyReason, stickyRules } from "../enforce/violations.ts";

export { relativeTo };

const FILE_TOOLS = new Set(["Read", "Edit", "Write", "MultiEdit", "NotebookEdit"]);

export const preToolUse: Handler = (payload, root) => {
  const name = payload.tool_name;
  if (isOwnTool(name)) {
    if (name.endsWith("__allow_once")) {
      try {
        allowOnce(root, payload);
      } catch {
        /* no pass recorded: the action stays blocked */
      }
    }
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
  const action = situation;
  let reason: string | undefined;
  let sticky: Rule[] = [];
  try {
    reason = denyReason(root, payload, store.rules, action);
    if (!reason) sticky = stickyRules(root, store.rules, action);
  } catch {
    /* enforcing is on top of reminding: fall back to the reminder */
  }
  if (reason) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } };
  // A rule broken before is shown every time, whatever this context has seen.
  const stickyIds = new Set(sticky.map((r) => r.id));
  const rules = recall(root, payload, store.rules, situation, "action").filter((r) => !stickyIds.has(r.id));
  if (!rules.length && !sticky.length) return;
  const text = [
    sticky.length ? ruleBlock("never-say-it-twice: You broke this rule before, do not do it again:", sticky) : "",
    rules.length ? ruleBlock(`never-say-it-twice: project rules for ${label}:`, rules) : "",
  ].filter(Boolean).join("\n");
  const out = context("PreToolUse", text);
  markShown(root, payload, [...stickyIds, ...rules.map((r) => r.id)], "action");
  return out;
};
