// PreToolUse: approve our own memory tools (C2), and bring up rules for the file or command (C8).
import { context, type Handler } from "./io.ts";
import { isOwnTool } from "./names.ts";
import { approveMode } from "../config.ts";
import { load } from "../store/store.ts";
import { recall, ruleBlock } from "./recall.ts";
import { normPath } from "../recall/glob.ts";

const FILE_TOOLS = new Set(["Read", "Edit", "Write", "MultiEdit", "NotebookEdit"]);

/** Project-relative path of an absolute or relative file path; undefined when it is outside the project. */
export function relativeTo(root: string, file: string): string | undefined {
  const r = root.replace(/\\/g, "/").replace(/\/+$/, "");
  const f = file.replace(/\\/g, "/");
  if (f.startsWith(r + "/")) return normPath(f.slice(r.length + 1));
  if (f.startsWith("/")) return undefined;
  const rel = normPath(f);
  return rel.split("/").includes("..") ? undefined : rel;
}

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

  const store = load(root);
  if (store.readOnly || store.rules.length === 0) return;
  const rules = recall(root, payload, store.rules, situation);
  if (!rules.length) return;
  return context("PreToolUse", ruleBlock(`never-say-it-twice: project rules for ${label}:`, rules));
};
