// Anchors: the files, folders and package.json scripts a rule points at. A rule is stale when one is gone.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { normPath, pathsIn } from "../recall/glob.ts";
import { relInside } from "../store/paths.ts";

/** The fixed folder or file of a glob: "src/pages/checkout/**" -> "src/pages/checkout"; "" when there is none. */
export function fixedPrefix(glob: string): string {
  const g = normPath(glob);
  const i = g.search(/[*?{[]/);
  if (i < 0) return g.replace(/\/+$/, "");
  return g.slice(0, Math.max(0, g.lastIndexOf("/", i))).replace(/\/+$/, "");
}

/** true = gone, false = there, undefined = can't tell (unreadable package.json). */
export function anchorMissing(root: string, anchor: string): boolean | undefined {
  const [file, frag] = [anchor.split("#")[0]!, anchor.includes("#") ? anchor.slice(anchor.indexOf("#") + 1) : undefined];
  const rel = relInside(root, fixedPrefix(file) || file);
  if (rel === undefined || !rel) return undefined; // outside the project or the root itself: not ours to judge
  if (!existsSync(join(root, rel))) return true;
  if (frag === undefined) return false;
  try {
    const obj = JSON.parse(readFileSync(join(root, rel), "utf8")) as Record<string, any>;
    // shortcut: two levels only ("scripts.test:unit"), enough for package.json scripts; extend if other pointers are needed.
    const [key, ...rest] = frag.split(".");
    return obj?.[key!]?.[rest.join(".")] === undefined;
  } catch {
    return undefined;
  }
}

/** Anchors that are there now, so a path that never existed (a typo, a planned file) is never recorded. */
export function existingAnchors(root: string, list: string[]): string[] {
  return [...new Set(list)].filter((a) => anchorMissing(root, a) === false);
}

/** What a new rule points at: its scope folders, and file paths written in its text, if they exist now. */
export function deriveAnchors(root: string, text: string, paths: string[] | undefined, extra: string[] = []): string[] {
  const words = pathsIn(text).filter((p) => !/[*?{[]/.test(p));
  return existingAnchors(root, [...extra, ...(paths ?? []).map(fixedPrefix).filter(Boolean), ...words]);
}
