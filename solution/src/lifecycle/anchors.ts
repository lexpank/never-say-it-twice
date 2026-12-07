// Anchors: the files, folders and package.json scripts a rule points at. A rule is stale when one is gone.
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { normPath, pathsIn } from "../recall/glob.ts";
import { relInside } from "../store/paths.ts";
import { CLAUSE, FORBID } from "../enforce/match.ts";
import { hasGit, lsFiles, newG } from "./git.ts";

/** The fixed folder or file of a glob: "src/pages/checkout/**" -> "src/pages/checkout"; "" when there is none. */
export function fixedPrefix(glob: string): string {
  const g = normPath(glob);
  const i = g.search(/[*?{[]/);
  if (i < 0) return g.replace(/\/+$/, "");
  return g.slice(0, Math.max(0, g.lastIndexOf("/", i))).replace(/\/+$/, "");
}

/** true = gone (no such file or folder), false = there, undefined = can't tell (permissions, I/O). */
export function pathGone(abs: string): boolean | undefined {
  try {
    lstatSync(abs);
    return false;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" ? true : undefined;
  }
}

/** true = gone, false = there, undefined = can't tell (unreadable package.json). */
export function anchorMissing(root: string, anchor: string): boolean | undefined {
  const [file, frag] = [anchor.split("#")[0]!, anchor.includes("#") ? anchor.slice(anchor.indexOf("#") + 1) : undefined];
  const rel = relInside(root, fixedPrefix(file) || file);
  if (rel === undefined || !rel) return undefined; // outside the project or the root itself: not ours to judge
  const gone = pathGone(join(root, rel));
  if (gone !== false) return gone;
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

/**
 * Anchors that are there now, so a path that never existed (a typo, a planned file) is never recorded. In a git repo
 * the path must also be tracked or new (not ignored): a build folder is gone after a clean or a fresh clone.
 */
export function existingAnchors(root: string, list: string[]): string[] {
  const g = newG(root);
  const files = hasGit(g) ? lsFiles(g) : undefined;
  const kept = (a: string) => {
    const p = fixedPrefix(a.split("#")[0]!);
    return !files || files.some((f) => f === p || f.startsWith(p + "/"));
  };
  return [...new Set(list)].filter((a) => anchorMissing(root, a) === false && kept(a));
}

/** What a new rule points at: its scope folders, and file paths written in its text, if they exist now. */
export function deriveAnchors(root: string, text: string, paths: string[] | undefined, extra: string[] = []): string[] {
  // a name only in a forbid clause that is no edit ("never ./deploy.sh") is what the rule keeps away from, not what it stands on
  let kept = text;
  for (const m of [...text.matchAll(FORBID)].reverse()) {
    const at = m.index + m[0].length;
    const clause = CLAUSE.exec(text.slice(at))![0];
    if (!/\b(?:edit|touch|modify|change|write|commit|delete|remove|add|overwrite|rename)\b/i.test(clause)) kept = kept.slice(0, at) + kept.slice(at + clause.length);
  }
  const words = pathsIn(text).filter((p) => !/[*?{[]/.test(p) && (kept === text || pathsIn(kept).includes(p)));
  return existingAnchors(root, [...extra, ...(paths ?? []).map(fixedPrefix).filter(Boolean), ...words]);
}
