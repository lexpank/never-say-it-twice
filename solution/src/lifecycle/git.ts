// A tiny git runner for the lifecycle sweep. No shell, a short timeout, and "unknown" (undefined) on any trouble:
// a slow or broken git must never change a rule's status.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

/** Where git runs, and the time after which every call gives up (so a sweep stays inside the hook budget). */
export type G = { root: string; deadline: number };

export const newG = (root: string, budgetMs = 1_000): G => ({ root, deadline: Date.now() + budgetMs });

export const hasGit = (g: G) => existsSync(join(g.root, ".git"));

/** Exit code and trimmed stdout; undefined when git is missing, timed out, or out of budget. */
export function git(g: G, args: string[]): { code: number; out: string } | undefined {
  const left = g.deadline - Date.now();
  if (left <= 0) return undefined;
  const r = spawnSync("git", args, {
    cwd: g.root,
    encoding: "utf8",
    timeout: Math.min(400, left),
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" },
  });
  if (r.error || r.status === null) return undefined;
  return { code: r.status, out: r.stdout.trim() };
}

const ok = (g: G, args: string[]) => {
  const r = git(g, args);
  return r && r.code === 0 ? r.out : undefined;
};

const refExists = (g: G, ref: string) => ok(g, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]) !== undefined;

/** origin/HEAD's target, else main, else master (as a ref name); undefined when none exists. */
export function defaultBranch(g: G): string | undefined {
  const head = ok(g, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
  const candidates = [head?.replace(/^refs\/remotes\//, ""), "main", "master"].filter((x): x is string => !!x);
  return candidates.find((c) => refExists(g, c));
}

export type Merged = "merged" | "not-merged" | "missing" | undefined;

/** Is the branch merged into the default branch? Local branch first, then origin/<branch>; squash merges by commit message. */
export function isMerged(g: G, branch: string): Merged {
  if (branch.startsWith("-")) return undefined; // never let a rule's text become a git option
  const def = defaultBranch(g);
  if (!def) return undefined;
  const ref = [branch, `origin/${branch}`].find((r) => refExists(g, r));
  if (ref) {
    const r = git(g, ["merge-base", "--is-ancestor", ref, def]);
    if (!r) return undefined;
    if (r.code === 0) return "merged";
  }
  // Squash merges leave no ancestry; the usual "Merge pull request … from x/branch" or "(#12) branch" text does.
  const hit = git(g, ["log", def, "--grep", branch, "-F", "-n", "1", "--format=%H"]);
  if (!hit) return undefined;
  if (hit.code === 0 && hit.out) return "merged";
  return ref ? "not-merged" : "missing";
}

/** Renames seen in git, [from, to] pairs: staged ones first, then the last 50 commits' ones. Whole-repo, so rename detection works. */
export function renames(g: G): [string, string][] {
  const out: [string, string][] = [];
  const staged = ok(g, ["diff", "--cached", "-M", "--name-status", "--diff-filter=R"]) ?? "";
  const past = ok(g, ["log", "--diff-filter=R", "--name-status", "-M", "-n", "50", "--format="]) ?? "";
  for (const line of `${staged}\n${past}`.split("\n")) {
    const [s, from, to] = line.split("\t");
    if (s?.startsWith("R") && from && to) out.push([from, to]);
  }
  return out;
}

/** Where did `path` (a file or folder) go? "src/legacy/api" with src/legacy/api/a.ts -> src/api/v1/a.ts gives "src/api/v1". */
export function renamedTo(all: [string, string][], path: string): string | undefined {
  for (const [from, to] of all) {
    if (from === path) return to;
    if (from.startsWith(path + "/")) {
      const tail = from.slice(path.length); // "/a.ts"
      return to.endsWith(tail) ? to.slice(0, -tail.length) : undefined;
    }
  }
  return undefined;
}

/** Tracked and untracked (not ignored) files, for glob checks. */
export function lsFiles(g: G): string[] | undefined {
  const r = ok(g, ["ls-files", "-co", "--exclude-standard"]);
  return r === undefined ? undefined : r.split("\n").filter(Boolean);
}

export const headSha = (g: G) => ok(g, ["rev-parse", "HEAD"]);
