// A tiny git runner for the lifecycle sweep. No shell, a short timeout, and "unknown" (undefined) on any trouble:
// a slow or broken git must never change a rule's status.
import { spawnSync } from "node:child_process";

/** Where git runs, and the time after which every call gives up (so a sweep stays inside the hook budget). */
export type G = { root: string; deadline: number };

export const newG = (root: string, budgetMs = 1_000): G => ({ root, deadline: Date.now() + budgetMs });

/** Is the project folder inside a git work tree? (Its root may be a subfolder of the repository.) */
export const hasGit = (g: G) => git(g, ["rev-parse", "--is-inside-work-tree"])?.out === "true";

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

const commitSha = (g: G, ref: string) => ok(g, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);

/** origin/HEAD's target, else main, else master; with the sha it points at. undefined when none exists. */
export function defaultBranch(g: G): { name: string; sha: string } | undefined {
  const head = ok(g, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
  for (const name of [head?.replace(/^refs\/remotes\//, ""), "main", "master"]) {
    const sha = name ? commitSha(g, `refs/${name.startsWith("origin/") ? "remotes/" : "heads/"}${name}`) : undefined;
    if (name && sha) return { name, sha };
  }
  return undefined;
}

export type Tip = { ref: string; sha: string };

/** Every local branch and origin/<branch> as branch name -> tip; a local branch wins over origin's. One git call. */
export function branchTips(g: G): Map<string, Tip> | undefined {
  const r = ok(g, ["for-each-ref", "--format=%(refname) %(objectname)", "refs/heads", "refs/remotes/origin"]);
  if (r === undefined) return undefined;
  const tips = new Map<string, Tip>();
  for (const line of r.split("\n").filter(Boolean)) {
    const [ref, sha] = line.split(" ") as [string, string];
    const local = ref.startsWith("refs/heads/");
    const name = ref.replace(/^refs\/(heads|remotes\/origin)\//, "");
    if (name !== "HEAD" && (local || !tips.has(name))) tips.set(name, { ref, sha });
  }
  return tips;
}

/** A deleted branch's last tip, from HEAD's reflog: the commit HEAD was on just before the latest checkout away from it. */
export function reflogTip(g: G, branch: string): string | undefined {
  const lines = ok(g, ["reflog", "HEAD", "--format=%H %gs"])?.split("\n") ?? [];
  const i = lines.findIndex((l) => l.slice(41).startsWith(`checkout: moving from ${branch} to `));
  return i < 0 ? undefined : lines[i + 1]?.slice(0, 40);
}

/** Refs (full names) whose tip is an ancestor of `sha`. One git call for all branches. */
export function mergedInto(g: G, sha: string): Set<string> | undefined {
  const r = ok(g, ["for-each-ref", `--merged=${sha}`, "--format=%(refname)", "refs/heads", "refs/remotes/origin"]);
  return r === undefined ? undefined : new Set(r.split("\n").filter(Boolean));
}

/** Is `a` an ancestor of `b`? undefined when git can't say. */
export function isAncestor(g: G, a: string, b: string): boolean | undefined {
  const r = git(g, ["merge-base", "--is-ancestor", a, b]);
  return r && r.code <= 1 ? r.code === 0 : undefined;
}

/**
 * Squash and rebase merges leave no ancestry. The default branch has the branch's work when every file the branch
 * changed (since it forked) is identical on both. shortcut: later edits to those files on the default branch hide
 * the merge (stays active); the sweep tries again, and `check_rules`/`update_rule` let the user settle it.
 */
export function holdsWork(g: G, def: string, tip: string): boolean | undefined {
  const names = ok(g, ["-c", "core.quotepath=false", "diff", "--name-only", "-z", `${def}...${tip}`]);
  if (names === undefined) return undefined;
  const files = names.split("\0").filter(Boolean);
  if (!files.length || files.length > 200) return false;
  const r = git(g, ["diff", "--quiet", def, tip, "--", ...files]);
  return r && r.code <= 1 ? r.code === 0 : undefined;
}

/** Renames seen in git, [from, to] pairs: staged ones first, then the last 50 commits' ones. Whole-repo, so rename detection works. */
export function renames(g: G): [string, string][] {
  const out: [string, string][] = [];
  const staged = ok(g, ["diff", "--relative", "--cached", "-M", "--name-status", "--diff-filter=R"]) ?? "";
  const past = ok(g, ["log", "--relative", "--diff-filter=R", "--name-status", "-M", "-n", "50", "--format="]) ?? "";
  for (const line of `${staged}\n${past}`.split("\n")) {
    const [s, from, to] = line.split("\t");
    if (s?.startsWith("R") && from && to) out.push([from, to]);
  }
  return out;
}

/** One rename step: where `path` (a file or folder) went, from any entry. */
function renameStep(all: [string, string][], path: string): string | undefined {
  for (const [from, to] of all) {
    if (from === path) return to;
    if (path.startsWith(from + "/")) return to + path.slice(from.length); // a file inside a moved folder
    if (from.startsWith(path + "/")) {
      const tail = from.slice(path.length); // "/a.ts"
      if (to.endsWith(tail)) return to.slice(0, -tail.length);
    }
  }
  return undefined;
}

/** Where did `path` go? "src/legacy/api" with src/legacy/api/a.ts -> src/api/v1/a.ts gives "src/api/v1"; a->b->c gives c. */
export function renamedTo(all: [string, string][], path: string): string | undefined {
  let cur = path;
  for (let i = 0; i < 10; i++) {
    const next = renameStep(all, cur);
    if (next === path) return undefined; // moved back
    if (!next) break;
    cur = next;
  }
  return cur === path ? undefined : cur;
}

/** Tracked and untracked (not ignored) files, for glob checks. -z: names with non-ASCII characters come back unquoted. `args` replaces -co; `under` limits it to a folder. */
export function lsFiles(g: G, args = ["-co"], under?: string): string[] | undefined {
  const r = ok(g, ["ls-files", "-z", ...args, "--exclude-standard", ...(under ? ["--", under] : [])]);
  return r === undefined ? undefined : r.split("\0").filter(Boolean);
}
