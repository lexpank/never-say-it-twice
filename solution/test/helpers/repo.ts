// A real throwaway git repo (main branch, one commit) for lifecycle tests.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_CONFIG_GLOBAL: "/dev/null" };

export function git(dir: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: dir, env: ENV, encoding: "utf8" }).trim();
}

export function write(dir: string, file: string, body = "x\n"): void {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), body);
}

/** git init -b main, with src/a/one.ts committed. */
export function tempRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "nsit-repo-"));
  git(dir, "init", "-q", "-b", "main");
  write(dir, "src/a/one.ts");
  write(dir, "package.json", JSON.stringify({ scripts: { "test:unit": "node --test" } }));
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

/** A branch with one commit of its own, left checked out on main again. */
export function branchWithCommit(dir: string, branch: string): void {
  git(dir, "checkout", "-q", "-b", branch);
  const file = `${branch.replace(/\//g, "-")}.txt`;
  write(dir, file);
  git(dir, "add", file); // only its own file: rules.json may be lying around untracked
  git(dir, "commit", "-q", "-m", `work on ${branch}`);
  git(dir, "checkout", "-q", "main");
}
