// Settings: whether our own memory tools run without a permission prompt, and where the failure log lives.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { memoryPaths } from "./store/paths.ts";

export type ApproveMode = "auto" | "ask";

function parse(v: unknown): ApproveMode | null {
  if (typeof v === "boolean") return v ? "auto" : "ask";
  if (typeof v !== "string") return null;
  const s = v.trim().toLowerCase();
  if (["auto", "true", "1", "yes", "on"].includes(s)) return "auto";
  if (["ask", "false", "0", "no", "off"].includes(s)) return "ask";
  return null;
}

/** env > .claude/memory/config.json > plugin option; null when none of them says anything. */
function setting(root: string, envName: string, key: string, optionName: string): ApproveMode | null {
  const fromEnv = parse(process.env[envName]);
  if (fromEnv) return fromEnv;
  try {
    const cfg = JSON.parse(readFileSync(join(memoryPaths(root).dir, "config.json"), "utf8")) as Record<string, unknown>;
    const fromFile = parse(cfg[key]);
    if (fromFile) return fromFile;
  } catch {
    /* no project config */
  }
  return parse(process.env[optionName]);
}

/** env NSIT_APPROVE_MEMORY_TOOLS > .claude/memory/config.json > plugin option > auto. */
export function approveMode(root: string): ApproveMode {
  return setting(root, "NSIT_APPROVE_MEMORY_TOOLS", "approveMemoryTools", "CLAUDE_PLUGIN_OPTION_AUTO_APPROVE_MEMORY_TOOLS") ?? "auto";
}

/** Keep the failure log in the committed .claude/memory/failures.json? Same order as above; default no. */
export function shareFailures(root: string): boolean {
  return setting(root, "NSIT_SHARE_FAILURES", "shareFailures", "CLAUDE_PLUGIN_OPTION_SHARE_FAILURES") === "auto";
}
