// A rule's backed_by counts only when the check is installed, exactly what propose_check generates for the rule now, and passes a positive and a negative case (S22).
// Nothing read from the project decides what runs: the expected text is regenerated from the rules, and only a file (or script) equal to it is executed. No shell, cwd = the project root, a short timeout, a total budget.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { load } from "../store/store.ts";
import { mdRules } from "./mdrules.ts";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Rule } from "../store/schema.ts";
import { readStats, updateStats, type CheckProof } from "../state/stats.ts";
import { ENV_LINES, hookText, pmChoice, preinstallScript, pushGroup, pushKinds, safeId } from "./checks.ts";

export const sha = (t: string) => createHash("sha1").update(t).digest("hex");
const ZERO = "0".repeat(40);
const FAKE = "1".repeat(40);
const STEP_MS = 1000;
/** All checks of a session start together. */
export const PROOF_BUDGET_MS = 2000;

class OutOfTime extends Error {}
type Verdict = { proven: boolean; reason?: string };
const no = (reason: string): Verdict => ({ proven: false, reason });

/** Time left for one more step: a step that would start after the deadline is not run (the verdict is then not cached). */
export function runner(root: string, deadline: number) {
  return (cmd: string, args: string[], o: { input?: string; env?: Record<string, string> } = {}) => {
    const left = deadline - Date.now();
    if (left < 50) throw new OutOfTime();
    // its own process group, killed whole afterwards: a timeout (or a hook that leaves a child behind) must not leave processes running
    const opts = { cwd: root, input: o.input, env: { ...process.env, ...o.env }, timeout: Math.min(STEP_MS, left), encoding: "utf8" as const, shell: false, detached: true }; // node honours detached in spawnSync, its typings do not list it
    const out = spawnSync(cmd, args, opts);
    if (out.pid) try { process.kill(-out.pid, "SIGKILL"); } catch { /* the group is gone */ }
    return out;
  };
}
type Run = ReturnType<typeof runner>;

// shortcut: a core.hooksPath set in the global git config does not change the key; it is picked up when the check file or .git/config changes
const mtime = (root: string, f: string) => { try { const st = statSync(join(root, f)); return `${st.mtimeMs}/${st.mode}`; } catch { return 0; } };
/** What a verdict depends on: the check, and the files that install or define it. */
const keyOf = (root: string, file: string) => [file, ".git/config", "package.json", ".gitignore"].map((f) => mtime(root, f)).join(":");

/** What the check must be, from the rules alone (a rule with an odd id, or one no template fits, has none). */
function expectedText(r: Rule, all: Rule[]): string | undefined {
  const file = r.backedBy!;
  if (/(^|\/)pre-push$/.test(file)) return ((g) => (g.length ? hookText(g).content : undefined))(pushGroup(r, all));
  if (file === "package.json") return ((c) => (c.use && c.banned.length && safeId(r) ? preinstallScript(c.use, r.id) : undefined))(pmChoice(r));
  if (file === ".gitignore") return ENV_LINES.join("\n");
}

function prePush(root: string, r: Rule, file: string, want: string, run: Run): Verdict {
  const dir = dirname(file);
  const path = run("git", ["config", "--get", "core.hooksPath"]).stdout?.trim();
  // git's rule: core.hooksPath, when set, is the only hooks folder; .git/hooks counts only without it
  if (!(path ? resolve(root, path) === resolve(root, dir) : dir === ".git/hooks")) return no(`not installed: run git config core.hooksPath ${dir}`);
  if (!(statSync(join(root, file)).mode & 0o111)) return no(`not installed: run chmod +x ${file}`);
  if (readFileSync(join(root, file), "utf8") !== want) return no("the file differs from what propose_check generates for these rules: not run");
  const k = pushKinds(r);
  if (!k.main && !k.forceAny && !k.forceMain) return no("no test known for this rule");
  let head = FAKE;
  let orphan = FAKE;
  let env: Record<string, string> = {};
  let scratch: string | undefined;
  try {
    if (!k.main) {
      // a force push needs real commits: HEAD is the remote, an unrelated commit of the same tree the local branch (not an ancestor of it).
      // The new commit goes to a scratch object folder (the repo's own objects are only read), so nothing is written into the project.
      head = run("git", ["rev-parse", "HEAD"]).stdout?.trim() ?? "";
      const objects = resolve(root, run("git", ["rev-parse", "--git-path", "objects"]).stdout?.trim() || ".git/objects");
      scratch = mkdtempSync(join(tmpdir(), "nsit-objects-"));
      env = { GIT_OBJECT_DIRECTORY: scratch, GIT_ALTERNATE_OBJECT_DIRECTORIES: objects };
      orphan = run("git", ["-c", "commit.gpgsign=false", "commit-tree", "HEAD^{tree}", "-m", "nsit check"], { env: { ...env, GIT_AUTHOR_NAME: "nsit", GIT_AUTHOR_EMAIL: "nsit@localhost", GIT_COMMITTER_NAME: "nsit", GIT_COMMITTER_EMAIL: "nsit@localhost" } }).stdout?.trim() ?? "";
      if (!/^[0-9a-f]{40}$/.test(head) || !/^[0-9a-f]{40}$/.test(orphan)) return no("not tested: no commit to test a force push with");
    }
    const cases = k.main
      ? [{ ref: "refs/heads/main", local: FAKE, remote: ZERO, block: true }, { ref: "refs/heads/feature-x", local: FAKE, remote: ZERO, block: false }]
      : [{ ref: k.forceAny ? "refs/heads/feature-x" : "refs/heads/main", local: orphan, remote: head, block: true }, { ref: "refs/heads/feature-x", local: k.forceAny ? head : orphan, remote: head, block: false }];
    for (const c of cases) {
      const out = run(join(root, file), ["origin", "none"], { input: `refs/heads/work ${c.local} ${c.ref} ${c.remote}\n`, env });
      if (out.status === null || out.error) return no("not tested: the hook did not finish");
      if ((out.status !== 0) !== c.block) return no(`failed its test: it ${c.block ? "let a forbidden push" : "stopped an allowed push"} (${c.ref})`);
    }
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
  return { proven: true };
}

function preinstall(root: string, r: Rule, want: string, run: Run): Verdict {
  let script: unknown;
  try {
    script = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts?.preinstall;
  } catch {
    return no("package.json is not readable");
  }
  if (typeof script !== "string") return no("not installed: package.json has no scripts.preinstall");
  if (script !== want) return no("the script differs from what propose_check generates for this rule: not run");
  const { banned, use } = pmChoice(r);
  const code = want.slice(9, -1);
  const agent = (m: string) => ({ npm_config_user_agent: `${m}/9.0.0 node/20` });
  if (!use || !banned.length) return no("no test known for this rule");
  for (const [m, block] of [[banned[0]!, true], [use, false]] as const) {
    const out = run(process.execPath, ["-e", code], { env: agent(m) });
    if (out.status === null || out.error) return no("not tested: the script did not finish");
    if ((out.status !== 0) !== block) return no(`failed its test: it ${block ? "allowed" : "refused"} ${m}`);
  }
  return { proven: true };
}

function gitignore(root: string, run: Run): Verdict {
  const lines = readFileSync(join(root, ".gitignore"), "utf8").split("\n").map((l) => l.trim());
  const missing = ENV_LINES.filter((l) => !lines.includes(l));
  if (missing.length) return no(`not installed: .gitignore lacks ${missing.join(", ")}`);
  for (const [p, ignored] of [[".env", true], [".env.example", false]] as const) {
    const out = run("git", ["check-ignore", "-q", p]);
    if (out.status === null) return no("not tested: git did not finish");
    if ((out.status === 0) !== ignored) return no(`not installed: git ${ignored ? "does not ignore" : "ignores"} ${p}`);
  }
  return { proven: true };
}

function verdict(root: string, r: Rule, want: string | undefined, run: Run): Verdict {
  const file = r.backedBy!;
  if (!existsSync(join(root, file))) return no(`${file} does not exist`);
  if (want === undefined) return no("no test known for this rule or file");
  if (/(^|\/)pre-push$/.test(file)) return prePush(root, r, file, want, run);
  if (file === "package.json") return preinstall(root, r, want, run);
  return gitignore(root, run);
}

/** Is this rule's check proven (as last verified)? */
export const isProven = (root: string, id: string): boolean => readStats(root)[id]?.check?.proven === true;

/** Why a backed rule's check does not count yet; empty when it does or the rule has none. */
export const backedNote = (r: Rule, st?: { check?: CheckProof }): string => (!r.backedBy ? "" : st?.check?.proven && st.check.file === r.backedBy ? `✔ backed by ${r.backedBy}` : `backed by ${r.backedBy} (${st?.check?.reason ?? "not verified yet"})`);

/**
 * Verify the checks of these rules (cached by the mtimes of the files involved), within a total time budget, and record the result in the stats.
 * Never throws: whatever cannot be verified stays unproven, and the rule is briefed and enforced as before.
 */
export function verifyBacked(root: string, rules: Rule[], budgetMs = PROOF_BUDGET_MS): void {
  try {
    const backed = rules.filter((r) => r.backedBy && r.status === "active");
    if (!backed.length) return;
    const stats = readStats(root);
    const store = load(root);
    const all = [...store.rules, ...mdRules(root, store.rules)];
    const run = runner(root, Date.now() + budgetMs);
    const done: Record<string, CheckProof> = {};
    for (const r of backed) {
      const check = stats[r.id]?.check;
      const want = expectedText(r, all);
      const key = `${keyOf(root, r.backedBy!)}:${sha(want ?? "")}`; // the rule text and its group are part of what was verified
      if (check && check.file === r.backedBy && check.key === key && typeof check.proven === "boolean") continue; // nothing it depends on changed
      try {
        const v = verdict(root, r, want, run);
        done[r.id] = { file: r.backedBy!, key, proven: v.proven, ...(v.reason ? { reason: v.reason } : {}) };
      } catch (e) {
        if (e instanceof OutOfTime) break; // the rest next time
        done[r.id] = { file: r.backedBy!, proven: false, reason: "could not be verified" }; // no key: tried again next time
      }
    }
    if (Object.keys(done).length) updateStats(root, (st) => { for (const [id, c] of Object.entries(done)) (st[id] ??= { surfaced: 0 }).check = c; });
  } catch {
    /* unproven */
  }
}
