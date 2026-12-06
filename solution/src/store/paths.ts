import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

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
    lock: join(dir, "rules.json.lock"),
    log: join(dir, "log.jsonl"),
    state: join(dir, "state"),
    gitignore: join(dir, ".gitignore"),
  };
}

/** What git should not keep inside .claude/memory/. rules.json itself is meant to be committed. */
export const MEMORY_GITIGNORE = "# never-say-it-twice: rules.json is shared; these are per-machine\nlog.jsonl\nstate/\n*.lock\n*.tmp\n";
