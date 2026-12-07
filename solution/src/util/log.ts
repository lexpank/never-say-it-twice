// Append-only audit log: what the plugin captured, surfaced, expired or blocked. Never committed.
// It only writes into an existing .claude/memory/ folder: an error in a project the plugin never
// learned anything about must not create files there.
import { existsSync } from "node:fs";
import { persist } from "../store/persist.ts";
import { memoryPaths } from "../store/paths.ts";

export type LogEntry = { event: string; [k: string]: unknown };

export function audit(root: string, entry: LogEntry): void {
  try {
    const p = memoryPaths(root);
    if (!existsSync(p.dir)) return;
    persist(root, "audit", p.log, { at: new Date().toISOString(), ...entry });
  } catch {
    /* logging must never break anything */
  }
}
