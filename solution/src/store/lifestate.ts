// Per-machine lifecycle state in the gitignored state/ folder: which rules this checkout sees as stale (a verdict
// about the files on disk, so it must never travel through rules.json), and what the merge checks learned.
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { memoryPaths } from "./paths.ts";
import { persist } from "./persist.ts";
import type { Rule } from "./schema.ts";

export type Life = {
  /** Rule id -> why this checkout sees it as stale. */
  stale: Record<string, { why: string; at: string }>;
  /** until-merged branch -> its tip when last seen with work of its own (still known after the branch is deleted). */
  tips: Record<string, string>;
  /** until-merged branch -> default branch sha when first seen, for rules saved without `base`. */
  bases: Record<string, string>;
  /** "tip|default sha" -> does the default branch hold all of the branch's changes (squash merge)? */
  squash: Record<string, boolean>;
  /** Promoted CLAUDE.md rules whose line is not in this checkout (told once; the rule is hidden here by an overlay). */
  srcGone?: string[];
  /** The stale list Claude was last told about. */
  staleShown?: string;
  /** When the user was last told what the rules did (saves and breaks). */
  summaryAt?: string;
};

const file = (root: string) => join(memoryPaths(root).state, "lifecycle.json");

export function readLife(root: string): Life {
  let o: Partial<Life> = {};
  try {
    o = JSON.parse(readFileSync(file(root), "utf8")) as Partial<Life>;
  } catch {
    /* none yet, or unreadable: start empty */
  }
  return { ...o, stale: o.stale ?? {}, tips: o.tips ?? {}, bases: o.bases ?? {}, squash: o.squash ?? {} };
}

export function writeLife(root: string, life: Life): void {
  mkdirSync(memoryPaths(root).state, { recursive: true });
  persist(root, "life", file(root), life);
}

/** Rules as this checkout sees them: an active rule that is stale here reads as stale (rules.json itself is untouched). */
export function overlayStale(root: string, rules: Rule[]): Rule[] {
  const { stale } = readLife(root);
  for (const r of rules) {
    const s = stale[r.id];
    if (s && r.status === "active") {
      r.status = "stale";
      r.ended = s;
    }
  }
  return rules;
}
