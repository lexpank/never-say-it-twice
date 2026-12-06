import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { commandFilter, sweep } from "../src/lifecycle/sweep.ts";
import { load, mutate } from "../src/store/store.ts";
import { handle } from "../src/hooks/io.ts";
import { sessionStart } from "../src/hooks/session-start.ts";
import { postToolUse } from "../src/hooks/post-tool.ts";
import { select } from "../src/recall/select.ts";
import { rule } from "./helpers/project.ts";
import { branchWithCommit, git, tempRepo, write } from "./helpers/repo.ts";

const put = (root: string, ...rs: ReturnType<typeof rule>[]) => mutate(root, (rules) => ({ rules: [...rules, ...rs], value: null }));
const get = (root: string, id: string) => load(root).rules.find((r) => r.id === id)!;
const stateOf = (root: string) => join(root, ".claude", "memory", "state", "sweep.json");

test("expiry: date, until-merged (merge and squash), until-file-gone, manual", () => {
  const d = tempRepo();
  branchWithCommit(d, "feature/a");
  branchWithCommit(d, "feature/b");
  branchWithCommit(d, "feature/open");
  git(d, "merge", "-q", "--no-ff", "-m", "Merge feature/a", "feature/a");
  git(d, "merge", "-q", "--squash", "feature/b");
  git(d, "commit", "-q", "-m", "squashed (#3) feature/b");
  put(
    d,
    rule({ id: "r_date", expires: { type: "date", at: "2020-01-01" } }),
    rule({ id: "r_merged", expires: { type: "until-merged", branch: "feature/a" } }),
    rule({ id: "r_squash", expires: { type: "until-merged", branch: "feature/b" } }),
    rule({ id: "r_open", expires: { type: "until-merged", branch: "feature/open" } }),
    rule({ id: "r_nobranch", expires: { type: "until-merged", branch: "feature/ghost" } }),
    rule({ id: "r_file", expires: { type: "until-file-gone", path: "src/a/one.ts" } }),
    rule({ id: "r_glob", expires: { type: "until-file-gone", path: "src/z/**" } }),
    rule({ id: "r_manual", expires: { type: "manual" } }),
  );
  const { changes } = sweep(d);
  const to = Object.fromEntries(changes.map((c) => [c.id, c.to]));
  assert.deepEqual(to, { r_date: "expired", r_merged: "expired", r_squash: "expired", r_nobranch: "stale", r_glob: "expired" });
  assert.match(get(d, "r_merged").ended!.why, /feature\/a merged into main/);
  assert.match(get(d, "r_nobranch").ended!.why, /can't find branch feature\/ghost/);
  assert.equal(get(d, "r_open").status, "active");
  assert.equal(get(d, "r_open").ended, undefined);
  // expired and stale rules are never recalled
  const live = load(d).rules;
  assert.deepEqual(select(live, { prompt: "text" }).map((m) => m.rule.id), []);
  assert.equal(live.filter((r) => r.status === "active").length, 3);
});

test("stale: anchor gone, with a rename hint; reactivated when it is back; retired and expired rules untouched", () => {
  const d = tempRepo();
  put(
    d,
    rule({ id: "r_a", anchors: ["src/a"] }),
    rule({ id: "r_s", anchors: ["package.json#scripts.test:unit"] }),
    rule({ id: "r_retired", status: "retired", anchors: ["src/gone"] }),
    rule({ id: "r_exp", status: "expired", anchors: ["src/gone"] }),
    rule({ id: "r_none" }),
  );
  git(d, "mv", "src/a", "src/b");
  write(d, "package.json", JSON.stringify({ scripts: {} }));
  const { changes } = sweep(d);
  assert.deepEqual(changes.map((c) => `${c.id}:${c.to}`).sort(), ["r_a:stale", "r_s:stale"]);
  assert.equal(get(d, "r_a").ended!.why, "src/a is gone; git shows it renamed to src/b");
  assert.equal(get(d, "r_retired").status, "retired");
  assert.equal(get(d, "r_exp").status, "expired");
  // the anchor comes back (e.g. another branch is checked out)
  git(d, "mv", "src/b", "src/a");
  const back = sweep(d, { force: true }).changes;
  assert.deepEqual(back.map((c) => `${c.id}:${c.to}`), ["r_a:active"]);
  assert.equal(get(d, "r_a").ended, undefined);
  assert.equal(get(d, "r_s").status, "stale");
});

test("no git, or a git that cannot answer: nothing changes for git-based rules; file rules still work", () => {
  const d = tempRepo();
  put(d, rule({ id: "r_m", expires: { type: "until-merged", branch: "main" } }), rule({ id: "r_g", expires: { type: "until-file-gone", path: "src/q/**" } }));
  rmSync(join(d, ".git"), { recursive: true });
  const { changes } = sweep(d);
  assert.deepEqual(changes.map((c) => c.id), []);
  assert.equal(get(d, "r_m").status, "active");
  const none = sweep(d, { force: true, budgetMs: -1 });
  assert.deepEqual(none.changes, []);
});

test("the cache stops a second full sweep from running git again", () => {
  const d = tempRepo();
  put(d, rule({ id: "r_open", expires: { type: "until-merged", branch: "feature/ghost" } }), rule({ id: "r_s", anchors: ["src/a"] }));
  assert.equal(sweep(d).changes.length, 1);
  assert.ok(existsSync(stateOf(d)));
  rmSync(join(d, "src/a"), { recursive: true });
  // same HEAD, same rules.json, same 10 minutes: skipped
  assert.equal(sweep(d).checked, 0);
  assert.equal(sweep(d, { force: true }).changes.length, 1);
});

test("SessionStart: expired and stale notes, expired not briefed; compact does not sweep", async () => {
  const d = tempRepo();
  branchWithCommit(d, "feature/checkout-redesign");
  git(d, "merge", "-q", "--no-ff", "-m", "Merge feature/checkout-redesign", "feature/checkout-redesign");
  put(
    d,
    rule({ id: "r_x", text: "Leave src/pages/checkout alone", expires: { type: "until-merged", branch: "feature/checkout-redesign" } }),
    rule({ id: "r_y", text: "Legacy API is frozen", anchors: ["src/a"], scope: { paths: ["src/a/**"] } }),
    rule({ id: "r_z", text: "Use pnpm" }),
  );
  git(d, "mv", "src/a", "src/api");
  const compact = JSON.parse(await handle(JSON.stringify({ session_id: "s", cwd: d, source: "compact" }), sessionStart));
  assert.doesNotMatch(compact.hookSpecificOutput.additionalContext, /lifted/);
  assert.equal(get(d, "r_x").status, "active");
  const out = JSON.parse(await handle(JSON.stringify({ session_id: "s", cwd: d, source: "startup" }), sessionStart));
  assert.equal(out.hookSpecificOutput.hookEventName, "SessionStart");
  const c = out.hookSpecificOutput.additionalContext as string;
  assert.match(c, /No longer applies, the restriction is lifted: Leave src\/pages\/checkout alone \(feature\/checkout-redesign merged into main\)/);
  assert.match(c, /These rules point at things that no longer exist.*Legacy API is frozen \[r_y\] \(src\/a is gone; git shows it renamed to src\/api\)/s);
  assert.match(c, /Use pnpm/);
  assert.doesNotMatch(c.split("No longer applies")[0]!.split("Rules for this project:")[1]!, /checkout|Legacy/);
  assert.match(out.systemMessage, /⌛ expired: Leave src\/pages\/checkout alone/);
  assert.match(out.systemMessage, /⚠ 1 rule may be stale/);
  // a second start: nothing new for the user, the stale list stays for Claude
  const again = JSON.parse(await handle(JSON.stringify({ session_id: "s2", cwd: d, source: "resume" }), sessionStart));
  assert.equal(again.systemMessage, undefined);
  assert.match(again.hookSpecificOutput.additionalContext, /Legacy API is frozen/);
});

test("commandFilter picks file-moving and git commands and the rules they touch", () => {
  assert.equal(commandFilter("npm test"), undefined);
  const f = commandFilter("git mv src/a src/b")!;
  assert.ok(f(rule({ anchors: ["src/a"] })));
  assert.ok(f(rule({ anchors: ["src/a/one.ts"] })));
  assert.ok(!f(rule({ anchors: ["lib/x"] })));
  assert.ok(!f(rule({ expires: { type: "until-merged", branch: "x" } })));
  const m = commandFilter("git merge feature/x")!;
  assert.ok(m(rule({ expires: { type: "until-merged", branch: "x" } })));
  assert.ok(commandFilter("rm -rf build")!(rule({ expires: { type: "until-file-gone", path: "build" } })));
});

test("PostToolUse: git mv flags the rule stale with the rename hint; git merge expires an until-merged rule; S3 context kept", async () => {
  const d = tempRepo();
  branchWithCommit(d, "feature/x");
  put(d, rule({ id: "r_a", text: "Keep src/a as is", anchors: ["src/a"] }), rule({ id: "r_m", text: "Wait for x", expires: { type: "until-merged", branch: "feature/x" } }));
  const post = async (command: string) =>
    JSON.parse(await handle(JSON.stringify({ session_id: "s", cwd: d, tool_name: "Bash", tool_input: { command }, tool_response: { stdout: "", stderr: "" } }), postToolUse) || "{}");
  assert.deepEqual(await post("ls src"), {});
  git(d, "mv", "src/a", "src/b");
  const one = await post("git mv src/a src/b");
  assert.equal(one.hookSpecificOutput.hookEventName, "PostToolUse");
  assert.match(one.hookSpecificOutput.additionalContext, /Keep src\/a as is.*renamed to src\/b/);
  assert.match(one.systemMessage, /⚠ 1 rule may be stale/);
  assert.equal(get(d, "r_m").status, "active", "a mv does not look at branches");
  git(d, "commit", "-q", "-m", "mv");
  git(d, "merge", "-q", "--no-ff", "-m", "Merge feature/x", "feature/x");
  const two = await post("git merge feature/x");
  assert.match(two.systemMessage, /⌛ expired: Wait for x \(feature\/x merged into main\)/);
  assert.equal(get(d, "r_m").status, "expired");
});
