import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/** The project this session works on: CLAUDE_PROJECT_DIR, else the nearest folder with .git above cwd. */
export function projectRoot(cwd?: string): string {
  const fromEnv = process.env.CLAUDE_PROJECT_DIR;
  if (fromEnv) return resolve(fromEnv);
  const start = resolve(cwd ?? process.cwd());
  let dir = start;
  for (;;) {
    if (existsSync(join(dir, ".git"))) return dir;
    const up = dirname(dir);
    if (up === dir) return start;
    dir = up;
  }
}

export type MemoryPaths = {
  root: string;
  dir: string;
  rules: string;
  /** A readable copy of the rules, for pull requests. */
  rulesmd: string;
  lock: string;
  log: string;
  state: string;
  gitignore: string;
};

export function memoryPaths(root: string): MemoryPaths {
  const dir = join(root, ".claude", "memory");
  return {
    root,
    dir,
    rules: join(dir, "rules.json"),
    rulesmd: join(dir, "RULES.md"),
    lock: join(dir, "rules.json.lock"),
    log: join(dir, "log.jsonl"),
    state: join(dir, "state"),
    gitignore: join(dir, ".gitignore"),
  };
}

/** What git should not keep inside .claude/memory/. rules.json itself is meant to be committed. */
export const MEMORY_GITIGNORE = "# never-say-it-twice: rules.json is shared; these are per-machine\nlog.jsonl\nstate/\n*.lock\n*.tmp\n";

const inside = (rel: string) => !isAbsolute(rel) && rel.split(sep)[0] !== "..";

/**
 * Path of `file` (absolute, or relative to the root) below the project root, "/"-separated; "" for the root
 * itself; undefined when it lies outside. ".." is resolved. The real path of the root, and of the file's
 * existing parent folder, is tried too, so symlinked roots (/var vs /private/var) still match.
 */
export function relInside(root: string, file: string): string | undefined {
  const abs = resolve(root, file);
  const roots = [resolve(root)];
  const files = [abs];
  try {
    roots.push(realpathSync(root));
  } catch {
    /* the root may not exist (yet) */
  }
  try {
    files.push(join(realpathSync(dirname(abs)), basename(abs)));
  } catch {
    /* the parent folder does not exist */
  }
  for (const f of files) {
    for (const r of roots) {
      const rel = relative(r, f);
      if (inside(rel)) return rel.split(sep).join("/");
    }
  }
  return undefined;
}

/** Project-relative path of a file; undefined when it is outside the project (or is the project folder). */
export function relativeTo(root: string, file: string): string | undefined {
  return relInside(root, file) || undefined;
}
