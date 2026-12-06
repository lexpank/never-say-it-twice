// Settings. Only one so far: whether our own memory tools run without a permission prompt.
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

/** env NSIT_APPROVE_MEMORY_TOOLS > .claude/memory/config.json > plugin option > auto. */
export function approveMode(root: string): ApproveMode {
  const fromEnv = parse(process.env.NSIT_APPROVE_MEMORY_TOOLS);
  if (fromEnv) return fromEnv;
  try {
    const cfg = JSON.parse(readFileSync(join(memoryPaths(root).dir, "config.json"), "utf8")) as Record<string, unknown>;
    const fromFile = parse(cfg.approveMemoryTools);
    if (fromFile) return fromFile;
  } catch {
    /* no project config */
  }
  return parse(process.env.CLAUDE_PLUGIN_OPTION_AUTO_APPROVE_MEMORY_TOOLS) ?? "auto";
}
