// How often each rule was surfaced (and, in S6, broken). In the project's ignored state/ folder,
// so rules.json only changes when the knowledge changes.
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { memoryPaths } from "../store/paths.ts";
import { waitBudget, withLock } from "../store/lock.ts";
import { ensureMemoryDir } from "../store/store.ts";
import { persist } from "../store/persist.ts";

export type Violation = { at: string; session: string; action: string };
/** Proof a rule steered Claude: a verified alternative after a deny or failure (of: its id), or the user's confirmation. */
export type Evidence = { at: string; session: string; kind: "alternative" | "confirmed"; action: string; of?: string };
/** What propose_check generated for the rule (hash of that text) and the last result of verifying the check (key: mtimes it was verified at). */
export type CheckProof = { file: string; hash: string; key?: string; proven?: boolean; reason?: string };
/** reminded: shown, then Claude took the right way unprompted; denied: a block happened; alternative/confirmed: evidence (see Evidence). */
export type RuleStats = { surfaced: number; lastSurfaced?: string; violations?: Violation[]; reminded?: number; denied?: number; alternative?: number; confirmed?: number; /** the last 10 */ evidence?: Evidence[]; check?: CheckProof; /** the session that saved the rule */ session?: string };
export type Stats = Record<string, RuleStats>;

export const violationCount = (s?: RuleStats): number => (s?.violations?.length ?? 0);

const file = (root: string) => join(memoryPaths(root).state, "stats.json");

export function readStats(root: string): Stats {
  try {
    const st = JSON.parse(readFileSync(file(root), "utf8")) as Stats;
    // before S22 a single "saves" count mixed weak and strong evidence: it is dropped, never read as alternative/confirmed
    for (const x of Object.values<Record<string, unknown>>(st as never)) (delete x.saves, delete x.savesTotal);
    return st;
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
