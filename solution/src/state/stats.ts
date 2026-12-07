// How often each rule was surfaced (and, in S6, broken). In the project's ignored state/ folder,
// so rules.json only changes when the knowledge changes.
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { memoryPaths } from "../store/paths.ts";
import { waitBudget, withLock } from "../store/lock.ts";
import { ensureMemoryDir } from "../store/store.ts";
import { persist } from "../store/persist.ts";

export type Violation = { at: string; session: string; action: string };
export type SaveHow = "recommended" | "deny" | "reminded";
/** A time the rule demonstrably steered Claude. */
export type Save = { at: string; session: string; how: SaveHow; action: string };
export type RuleStats = { surfaced: number; lastSurfaced?: string; violations?: Violation[]; /** the last 10 saves */ saves?: Save[]; savesTotal?: number; /** the session that saved the rule */ session?: string };
export type Stats = Record<string, RuleStats>;

export const violationCount = (s?: RuleStats): number => (s?.violations?.length ?? 0);

const file = (root: string) => join(memoryPaths(root).state, "stats.json");

export function readStats(root: string): Stats {
  try {
    return JSON.parse(readFileSync(file(root), "utf8")) as Stats;
  } catch {
    return {};
  }
}

export function updateStats(root: string, fn: (s: Stats) => void): void {
  const f = file(root);
  ensureMemoryDir(memoryPaths(root)); // so the folder's .gitignore exists before anything lands in state/
  mkdirSync(memoryPaths(root).state, { recursive: true });
  withLock(
    `${f}.lock`,
    () => {
      const s = readStats(root);
      fn(s);
      persist(root, "stats", f, s);
    },
    waitBudget(800), // under the hook budget
  );
}

export function countSurfaced(root: string, ids: string[]): void {
  if (!ids.length) return;
  const at = new Date().toISOString();
  updateStats(root, (s) => {
    for (const id of ids) {
      const r = (s[id] ??= { surfaced: 0 });
      r.surfaced++;
      r.lastSurfaced = at;
    }
  });
}
