// Append-only audit log: what the plugin captured, surfaced, expired or blocked. Never committed.
import { appendFileSync, mkdirSync } from "node:fs";
import { contextFor, scrubDeep } from "../secrets/scrub.ts";
import { ensureMemoryDir } from "../store/store.ts";
import { memoryPaths } from "../store/paths.ts";

export type LogEntry = { event: string; [k: string]: unknown };

export function audit(root: string, entry: LogEntry): void {
  try {
    const p = memoryPaths(root);
    ensureMemoryDir(p);
    mkdirSync(p.dir, { recursive: true });
    const clean = scrubDeep({ at: new Date().toISOString(), ...entry }, contextFor(root));
    appendFileSync(p.log, JSON.stringify(clean) + "\n");
  } catch {
    /* logging must never break anything */
  }
}
