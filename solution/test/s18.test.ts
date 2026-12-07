import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { TOOLS, runTool } from "../src/mcp/tools.ts";
import { runHook } from "./helpers/run.ts";
import { sweep } from "../src/lifecycle/sweep.ts";
import { load, mutate } from "../src/store/store.ts";
import { rule } from "./helpers/project.ts";
import { branchWithCommit, git, tempRepo, write } from "./helpers/repo.ts";

const put = (root: string, ...rs: ReturnType<typeof rule>[]) => mutate(root, (rules) => ({ rules: [...rules, ...rs], value: null }));
const get = (root: string, id: string) => load(root).rules.find((r) => r.id === id)!;
const gone = (id: string, path: string) => rule({ id, expires: { type: "until-file-gone", path } });

test("E1: a deleted tracked match (unstaged or staged) expires a wildcard; an untracked existing match keeps it", () => {
  for (const staged of [false, true]) {
    const d = tempRepo();
    write(d, "gen/a.ts");
    git(d, "add", "."), git(d, "commit", "-q", "-m", "gen");
    put(d, gone("r_g", "gen/*.ts"));
    rmSync(join(d, "gen/a.ts"));
    if (staged) git(d, "rm", "-q", "--cached", "gen/a.ts");
    sweep(d);
    assert.equal(get(d, "r_g").status, "expired", `staged=${staged}`);
  }
  const d = tempRepo();
  write(d, "gen/a.ts");
  git(d, "add", "."), git(d, "commit", "-q", "-m", "gen");
  put(d, gone("r_g", "gen/*.ts"));
  rmSync(join(d, "gen/a.ts"));
  write(d, "gen/b.ts");
  sweep(d);
  assert.equal(get(d, "r_g").status, "active");
});

test("E2: an incomplete listing (depth bound, unreadable folder, git timeout) keeps the rule; a match in the readable part keeps it too", (t) => {
  const d = tempRepo();
  write(d, "a/b/c/d/e/f/g/h/deep.gen");
  put(d, gone("r_deep", "**/*.gen"), gone("r_none", "src/z/**"));
  rmSync(join(d, ".git"), { recursive: true });
  sweep(d);
  assert.equal(get(d, "r_deep").status, "active", "beyond depth 6");
  assert.equal(get(d, "r_none").status, "active", "the bounded walk is not complete");
  if (process.getuid?.() !== 0) {
    const u = tempRepo();
    mkdirSync(join(u, "locked"));
    write(u, "ok/a.txt");
    chmodSync(join(u, "locked"), 0);
    t.after(() => chmodSync(join(u, "locked"), 0o755));
    put(u, gone("r_a", "**/*.gen"), gone("r_b", "ok/*.txt"));
    rmSync(join(u, ".git"), { recursive: true });
    sweep(u);
    assert.equal(get(u, "r_a").status, "active", "unreadable folder");
    assert.equal(get(u, "r_b").status, "active", "a match in the readable part");
  }
  const g = tempRepo();
  put(g, gone("r_g", "nothing/*.x"));
  sweep(g, { budgetMs: 1 });
  assert.equal(get(g, "r_g").status, "active", "git out of budget");
});

test("E3: an edit between evaluation and commit wins: no expiry on the old condition, no stale verdict on old anchors", () => {
  const d = tempRepo();
  write(d, "old.txt");
  put(d, gone("r_e", "old.txt"), rule({ id: "r_s", anchors: ["src/gone"] }));
  rmSync(join(d, "old.txt"));
  const future = new Date(Date.now() + 864e5 * 30).toISOString();
  const { changes } = sweep(d, {
    beforeCommit: () =>
      mutate(d, (rs) => {
        for (const r of rs) {
          if (r.id === "r_e") r.expires = { type: "date", at: future };
          else r.anchors = ["src/a"];
        }
        return { rules: rs, value: null };
      }),
  });
  assert.deepEqual(changes, []);
  assert.deepEqual(get(d, "r_e").expires, { type: "date", at: future });
  assert.equal(get(d, "r_e").status, "active");
  assert.equal(get(d, "r_s").status, "active", "no stale overlay from the old anchors");
  assert.equal(sweep(d).changes.length, 0);
});

const asMerged = (d: string, id: string, branch: string) => rule({ id, text: "Do not touch checkout/ until feature/x is merged", expires: { type: "until-merged", branch, base: git(d, "rev-parse", "main") } });
const call = (d: string, args: Record<string, unknown>) => runTool(TOOLS.find((t) => t.name === "update_rule")!, args, d);
const out = (r: ReturnType<typeof call>) => r.content[0]!.text;

test("E4: merged: true ends a lost freeze with the confirmed why; refusals; expires null refused", () => {
  const d = tempRepo();
  put(d, asMerged(d, "r_m", "feature/x"), rule({ id: "r_plain" }), asMerged(d, "r_open", "feature/open"));
  branchWithCommit(d, "feature/x");
  branchWithCommit(d, "feature/open");
  sweep(d); // sees the work
  git(d, "branch", "-D", "feature/x"); // gone, never merged: lost
  assert.match(sweep(d).notes.join(" "), /r_m merged: true/, "the note points at it");
  assert.match(out(call(d, { id: "r_m", expires: null })), /merged: true/);
  assert.equal(get(d, "r_m").status, "active");
  assert.match(out(call(d, { id: "r_open", merged: true })), /still open/);
  assert.match(out(call(d, { id: "r_plain", merged: true })), /not an active until-merged/);
  assert.match(out(call(d, { id: "r_m", merged: true })).slice(0, 200), /updated/);
  const r = get(d, "r_m");
  assert.equal(r.status, "expired");
  assert.equal(r.ended!.why, "user confirmed feature/x was merged (git could not tell)");
});

test("E4: the approval prompt for merged: true names the branch", () => {
  const d = tempRepo();
  put(d, asMerged(d, "r_m", "feature/x"));
  const o = runHook("pre-tool-use", { session_id: "s", cwd: d, hook_event_name: "PreToolUse", tool_use_id: "t1", tool_name: "mcp__plugin_never-say-it-twice_memory__update_rule", tool_input: { id: "r_m", merged: true } }, d).json;
  assert.equal(o.hookSpecificOutput.permissionDecision, "ask");
  assert.match(o.hookSpecificOutput.permissionDecisionReason, /Confirm feature\/x was merged: rule r_m .* ends/);
});
