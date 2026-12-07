import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { commandFilter, sweep } from "../src/lifecycle/sweep.ts";
import { load, mutate } from "../src/store/store.ts";
import { readLife } from "../src/store/lifestate.ts";
import { handle } from "../src/hooks/io.ts";
import { sessionStart } from "../src/hooks/session-start.ts";
import { postToolUse } from "../src/hooks/post-tool.ts";
import { postToolUseFailure } from "../src/hooks/post-failure.ts";
import { select } from "../src/recall/select.ts";
import { rule } from "./helpers/project.ts";
import { branchWithCommit, git, tempRepo, write } from "./helpers/repo.ts";

const put = (root: string, ...rs: ReturnType<typeof rule>[]) => mutate(root, (rules) => ({ rules: [...rules, ...rs], value: null }));
const get = (root: string, id: string) => load(root).rules.find((r) => r.id === id)!;
const rulesFile = (root: string) => readFileSync(join(root, ".claude", "memory", "rules.json"), "utf8");
/** A branch rule as `remember` saves it: with the default branch's sha at that moment. */
const until = (d: string, id: string, branch: string) => rule({ id, expires: { type: "until-merged", branch, base: git(d, "rev-parse", "main") } });

test("expiry: date, until-file-gone, manual; a branch that was never created is not stale", () => {
  const d = tempRepo();
  put(
    d,
    rule({ id: "r_date", expires: { type: "date", at: "2020-01-01" } }),
    until(d, "r_nobranch", "feature/ghost"),
    rule({ id: "r_file", expires: { type: "until-file-gone", path: "src/a/one.ts" } }),
    rule({ id: "r_glob", expires: { type: "until-file-gone", path: "src/z/**" } }),
    rule({ id: "r_manual", expires: { type: "manual" } }),
  );
  const { changes } = sweep(d);
  assert.deepEqual(Object.fromEntries(changes.map((c) => [c.id, c.to])), { r_date: "expired", r_glob: "expired" });
  assert.match(get(d, "r_glob").ended!.why, /src\/z\/\*\* is gone/);
  assert.equal(get(d, "r_nobranch").status, "active");
  assert.equal(get(d, "r_nobranch").ended, undefined);
  assert.deepEqual(select(load(d).rules, { prompt: "text" }).map((m) => m.rule.id), []);
  assert.equal(load(d).rules.filter((r) => r.status === "active").length, 3);
});

test("until-merged: a fresh branch (git branch, git switch -c) or one not created yet stays active and nothing is written", () => {
  const d = tempRepo();
  put(d, until(d, "r_branch", "feature/a"), until(d, "r_switch", "feature/b"), until(d, "r_later", "feature/c"));
  git(d, "branch", "feature/a");
  git(d, "switch", "-q", "-c", "feature/b");
  const before = rulesFile(d);
  assert.deepEqual(sweep(d).changes, []);
  assert.equal(rulesFile(d), before);
  assert.deepEqual(readLife(d).stale, {});
  assert.deepEqual(readLife(d).tips, {}, "no work on them yet: nothing recorded");
  assert.deepEqual(sweep(d).notes, []);
});

test("until-merged: created later with commits, then merged: merge commit, fast-forward, squash; branch kept or deleted", () => {
  const cases: [string, (d: string, b: string) => void, boolean][] = [
    ["merge commit", (d, b) => git(d, "merge", "-q", "--no-ff", "-m", "Merge branch", b), false],
    ["fast-forward", (d, b) => git(d, "merge", "-q", "--ff-only", b), false],
    ["squash (GitHub style message)", (d, b) => (git(d, "merge", "-q", "--squash", b), git(d, "commit", "-q", "-m", "Redesign checkout (#42)")), false],
    ["rebase merge (cherry-pick)", (d, b) => git(d, "cherry-pick", b), false],
    ["merge commit, branch deleted", (d, b) => (git(d, "merge", "-q", "--no-ff", "-m", "Merge branch", b), git(d, "branch", "-d", b)), true],
    ["fast-forward, branch deleted", (d, b) => (git(d, "merge", "-q", "--ff-only", b), git(d, "branch", "-d", b)), true],
    ["squash, branch deleted", (d, b) => (git(d, "merge", "-q", "--squash", b), git(d, "commit", "-q", "-m", "Redesign checkout (#42)"), git(d, "branch", "-D", b)), true],
  ];
  for (const [name, act, deleted] of cases) {
    const d = tempRepo();
    put(d, until(d, "r_x", "feature/x"));
    branchWithCommit(d, "feature/x");
    assert.deepEqual(sweep(d).changes, [], name); // open; its work is seen (a git commit hook does this)
    act(d, "feature/x");
    const { changes } = sweep(d);
    assert.deepEqual(changes.map((c) => c.to), ["expired"], name);
    assert.match(get(d, "r_x").ended!.why, /feature\/x merged into main/, `${name} ${deleted}`);
  }
});

test("until-merged: main commits that only mention the branch name, or an older merge of another branch, change nothing", () => {
  const d = tempRepo();
  put(d, until(d, "r_staging", "staging"), until(d, "r_pay", "feature/pay"), until(d, "r_never", "feature/never"), until(d, "r_co", "feature/checkout"));
  branchWithCommit(d, "staging");
  branchWithCommit(d, "feature/pay");
  branchWithCommit(d, "feature/checkout");
  branchWithCommit(d, "feature/checkout-v2");
  git(d, "merge", "-q", "--no-ff", "-m", "Merge branch 'feature/checkout-v2'", "feature/checkout-v2");
  for (const m of ["fix staging url", "prep for feature/pay", "Merge pull request #7 from org/feature/never"]) {
    write(d, `f-${m.length}.txt`);
    git(d, "add", `f-${m.length}.txt`);
    git(d, "commit", "-q", "-m", m);
  }
  assert.deepEqual(sweep(d).changes, []);
  assert.deepEqual(sweep(d).changes, []);
  assert.equal(load(d).rules.filter((r) => r.status === "active").length, 4);
});

test("until-merged: a branch deleted without being merged stays active, with one briefing line", async () => {
  const d = tempRepo();
  put(d, until(d, "r_x", "feature/x"));
  branchWithCommit(d, "feature/x");
  sweep(d);
  git(d, "branch", "-D", "feature/x");
  const { changes, notes } = sweep(d);
  assert.deepEqual(changes, []);
  assert.equal(notes.length, 1);
  assert.match(notes[0]!, /feature\/x is gone.*\[r_x\].*whether feature\/x was merged.*merged: true/);
  assert.equal(get(d, "r_x").status, "active");
  const out = JSON.parse(await handle(JSON.stringify({ session_id: "s", cwd: d, source: "startup" }), sessionStart));
  assert.equal((out.hookSpecificOutput.additionalContext.match(/feature\/x is gone/g) ?? []).length, 1);
});

test("until-merged: work, merge and branch delete all between sweeps (reflog); unmerged and never-existed cases", () => {
  const work = (d: string) => (git(d, "switch", "-q", "feature/x"), write(d, "x.txt"), git(d, "add", "x.txt"), git(d, "commit", "-q", "-m", "x"), git(d, "switch", "-q", "main"));
  const cases: [string, (d: string) => void, string][] = [
    ["squash", (d) => (git(d, "merge", "-q", "--squash", "feature/x"), git(d, "commit", "-q", "-m", "Redesign (#42)")), "expired"],
    ["merge commit", (d) => git(d, "merge", "-q", "--no-ff", "-m", "Merge", "feature/x"), "expired"],
    ["fast-forward", (d) => git(d, "merge", "-q", "--ff-only", "feature/x"), "expired"],
    ["unmerged", (d) => (write(d, "m.txt"), git(d, "add", "m.txt"), git(d, "commit", "-q", "-m", "other")), "gone"],
  ];
  for (const [name, act, want] of cases) {
    const d = tempRepo();
    put(d, until(d, "r_x", "feature/x"));
    git(d, "branch", "feature/x");
    assert.deepEqual(sweep(d).changes, []);
    work(d);
    act(d);
    git(d, "branch", "-D", "feature/x");
    const { changes, notes } = sweep(d);
    if (want === "expired") assert.deepEqual(changes.map((c) => c.to), ["expired"], name);
    else (assert.deepEqual(changes, [], name), assert.match(notes[0]!, /feature\/x is gone/), assert.equal(get(d, "r_x").status, "active"));
  }
  const d = tempRepo(); // never existed: waiting while main is at base, a briefing line once main moved
  put(d, until(d, "r_x", "feature/x"));
  assert.deepEqual(sweep(d).notes, []);
  write(d, "m.txt");
  git(d, "add", "m.txt");
  git(d, "commit", "-q", "-m", "other");
  const { changes, notes } = sweep(d);
  assert.deepEqual(changes, []);
  assert.match(notes[0]!, /Can't find branch feature\/x and main has new commits.*\[r_x\]/);
  assert.equal(get(d, "r_x").status, "active");
});

test("until-merged: a rule saved without base takes the default branch's sha when first seen", () => {
  const d = tempRepo();
  put(d, rule({ id: "r_old", expires: { type: "until-merged", branch: "feature/x" } }));
  git(d, "branch", "feature/x");
  assert.deepEqual(sweep(d).changes, []);
  assert.ok(readLife(d).bases["feature/x"]);
  git(d, "switch", "-q", "feature/x"); // it exists at main's tip: now it gets work of its own
  write(d, "x.txt");
  git(d, "add", "x.txt");
  git(d, "commit", "-q", "-m", "x");
  git(d, "switch", "-q", "main");
  git(d, "merge", "-q", "--ff-only", "feature/x");
  assert.deepEqual(sweep(d).changes.map((c) => c.to), ["expired"]);
});

test("stale: anchor gone, with a rename hint; back when it returns; retired and expired rules untouched; rules.json untouched", () => {
  const d = tempRepo();
  put(
    d,
    rule({ id: "r_a", anchors: ["src/a"] }),
    rule({ id: "r_s", anchors: ["package.json#scripts.test:unit"] }),
    rule({ id: "r_retired", status: "retired", anchors: ["src/gone"] }),
    rule({ id: "r_exp", status: "expired", anchors: ["src/gone"] }),
    rule({ id: "r_none" }),
  );
  const file = rulesFile(d);
  git(d, "mv", "src/a", "src/b");
  write(d, "package.json", JSON.stringify({ scripts: {} }));
  const { changes } = sweep(d);
  assert.deepEqual(changes.map((c) => `${c.id}:${c.to}`).sort(), ["r_a:stale", "r_s:stale"]);
  assert.equal(get(d, "r_a").status, "stale");
  assert.equal(get(d, "r_a").ended!.why, "src/a is gone; git shows it renamed to src/b");
  assert.equal(rulesFile(d), file, "a stale verdict is per checkout: it never goes into rules.json");
  assert.equal(get(d, "r_retired").status, "retired");
  assert.equal(get(d, "r_exp").status, "expired");
  assert.deepEqual(sweep(d).changes, [], "nothing new the second time");
  git(d, "mv", "src/b", "src/a");
  assert.deepEqual(sweep(d).changes.map((c) => `${c.id}:${c.to}`), ["r_a:active"]);
  assert.equal(get(d, "r_a").status, "active");
  assert.equal(get(d, "r_s").status, "stale");
});

test("no git, or a git that cannot answer: branch rules stay; file rules still work, globs by a bounded walk", () => {
  const d = tempRepo();
  write(d, "src/q/x.ts");
  write(d, "node_modules/p/src/z/hidden.ts");
  put(
    d,
    rule({ id: "r_m", expires: { type: "until-merged", branch: "main" } }),
    rule({ id: "r_g", expires: { type: "until-file-gone", path: "src/q/**" } }),
    rule({ id: "r_h", expires: { type: "until-file-gone", path: "**/hidden.ts" } }),
    rule({ id: "r_z", expires: { type: "until-file-gone", path: "src/z/**" } }),
  );
  rmSync(join(d, ".git"), { recursive: true });
  assert.deepEqual(sweep(d).changes.map((c) => c.id).sort(), ["r_h", "r_z"]);
  assert.equal(get(d, "r_m").status, "active");
  assert.equal(get(d, "r_g").status, "active");
  assert.deepEqual(sweep(d, { budgetMs: -1 }).changes, []);
});

test("every sweep looks at the disk: a deletion right after a sweep is seen at once", () => {
  const d = tempRepo();
  put(d, rule({ id: "r_s", anchors: ["src/a"] }), until(d, "r_open", "feature/ghost"));
  assert.deepEqual(sweep(d).changes, []);
  rmSync(join(d, "src/a"), { recursive: true });
  assert.equal(sweep(d).changes.length, 1);
});

const send = async (d: string, handler: typeof postToolUse, payload: object) =>
  JSON.parse((await handle(JSON.stringify({ session_id: "s", cwd: d, tool_name: "Bash", ...payload }), handler)) || "{}");
const post = (d: string, command: string) => send(d, postToolUse, { tool_input: { command }, tool_response: { stdout: "", stderr: "", interrupted: false } });

test("SessionStart: expired and stale notes, expired not briefed; compact does not sweep; the stale list is repeated only when it changes", async () => {
  const d = tempRepo();
  put(
    d,
    until(d, "r_x", "feature/checkout-redesign"),
    rule({ id: "r_y", text: "Legacy API is frozen", anchors: ["src/a"], scope: { paths: ["src/a/**"] } }),
    rule({ id: "r_z", text: "Use pnpm" }),
  );
  branchWithCommit(d, "feature/checkout-redesign");
  sweep(d);
  git(d, "merge", "-q", "--no-ff", "-m", "Merge feature/checkout-redesign", "feature/checkout-redesign");
  git(d, "mv", "src/a", "src/api");
  const start = async (source: string, sid = "s") => JSON.parse(await handle(JSON.stringify({ session_id: sid, cwd: d, source }), sessionStart));
  const compact = await start("compact");
  assert.doesNotMatch(compact.hookSpecificOutput.additionalContext, /lifted/);
  assert.equal(get(d, "r_x").status, "active");
  const out = await start("startup");
  assert.equal(out.hookSpecificOutput.hookEventName, "SessionStart");
  const c = out.hookSpecificOutput.additionalContext as string;
  assert.match(c, /No longer applies, the restriction is lifted: .*\(feature\/checkout-redesign merged into main\)/);
  assert.match(c, /These rules point at things that no longer exist.*Legacy API is frozen \[r_y\] \(src\/a is gone; git shows it renamed to src\/api\)/s);
  assert.match(c, /Use pnpm/);
  assert.match(out.systemMessage, /⌛ expired/);
  assert.match(out.systemMessage, /⚠ 1 rule may be stale/);
  const again = await start("resume", "s2");
  assert.equal(again.systemMessage, undefined);
  assert.doesNotMatch(again.hookSpecificOutput.additionalContext, /point at things that no longer exist/, "told once");
  git(d, "mv", "src/api", "src/a");
  write(d, "src/b/x.ts");
  put(d, rule({ id: "r_w", text: "B is frozen", anchors: ["src/b"] }));
  rmSync(join(d, "src/b"), { recursive: true });
  assert.match((await start("resume", "s3")).hookSpecificOutput.additionalContext, /B is frozen \[r_w\]/, "the list changed: told again");
});

test("SessionStart: many stale rules make a short user line", async () => {
  const d = tempRepo();
  put(d, ...[1, 2, 3, 4, 5].map((i) => rule({ id: `r_${i}`, text: `Rule ${i}`, anchors: [`gone${i}`] })));
  write(d, "gone1"), write(d, "gone2"), write(d, "gone3"), write(d, "gone4"), write(d, "gone5");
  for (const i of [1, 2, 3, 4, 5]) rmSync(join(d, `gone${i}`));
  const out = JSON.parse(await handle(JSON.stringify({ session_id: "s", cwd: d, source: "startup" }), sessionStart));
  assert.match(out.systemMessage, /⚠ 5 rules may be stale: .*and 2 more$/);
  assert.equal(out.systemMessage.split("\n").length, 1);
});

test("commandFilter: file-moving and branch-changing commands, relative or absolute, and the moves they show", () => {
  const d = tempRepo();
  assert.equal(commandFilter("npm test", d), undefined);
  const f = commandFilter("git mv src/a src/b", d)!;
  assert.ok(f.only(rule({ anchors: ["src/a"] })));
  assert.ok(f.only(rule({ anchors: ["src/a/one.ts"] })));
  assert.ok(!f.only(rule({ anchors: ["lib/x"] })));
  assert.ok(!f.only(rule({ expires: { type: "until-merged", branch: "x" } })));
  assert.deepEqual(f.moves, [["src/a", "src/b"]]);
  assert.deepEqual(commandFilter("mv -f src/a 'src/b'", d)!.moves, [["src/a", "src/b"]]);
  assert.deepEqual(commandFilter("rm -rf src/a", d)!.moves, []);
  assert.ok(commandFilter(`rm -rf ${d}/build`, d)!.only(rule({ expires: { type: "until-file-gone", path: "build" } })));
  for (const c of ["git merge feature/x", "git checkout main", "git switch -q x", "git pull", "git rebase main", "git reset --hard", "git restore .", "git stash pop"])
    assert.ok(commandFilter(c, d)!.only(rule({ anchors: ["somewhere/else"] })), c);
  const commit = commandFilter("git commit -m x", d)!;
  assert.ok(commit.only(rule({ expires: { type: "until-merged", branch: "x" } })));
  assert.ok(!commit.only(rule({ anchors: ["src/a"] })));
});

test("PostToolUse: git mv, plain mv and rm -rf with an absolute path flag rules stale with hints; git merge expires; S3 context kept", async () => {
  const d = tempRepo();
  put(d, rule({ id: "r_a", text: "Keep src/a as is", anchors: ["src/a"] }), until(d, "r_m", "feature/x"));
  branchWithCommit(d, "feature/x");
  assert.deepEqual(await post(d, "ls src"), {});
  git(d, "mv", "src/a", "src/b");
  const one = await post(d, "git mv src/a src/b");
  assert.equal(one.hookSpecificOutput.hookEventName, "PostToolUse");
  assert.match(one.hookSpecificOutput.additionalContext, /Keep src\/a as is.*renamed to src\/b/);
  assert.match(one.systemMessage, /⚠ 1 rule may be stale/);
  assert.equal(get(d, "r_m").status, "active");
  git(d, "commit", "-q", "-m", "mv");
  await post(d, "git commit -qm mv"); // the commit hook sees the branch's work
  git(d, "merge", "-q", "--no-ff", "-m", "Merge feature/x", "feature/x");
  const two = await post(d, "git merge feature/x");
  assert.match(two.systemMessage, /⌛ expired: .* \(feature\/x merged into main\)/);
  assert.equal(get(d, "r_m").status, "expired");
});

test("PostToolUse: plain mv gets the rename hint from the command; an absolute rm path is seen", async () => {
  const d = tempRepo();
  put(d, rule({ id: "r_a", text: "Keep src/a as is", anchors: ["src/a"] }));
  rmSync(join(d, "src/a"), { recursive: true });
  write(d, "src/b/one.ts");
  const mv = await post(d, "mv src/a src/b");
  assert.match(mv.hookSpecificOutput.additionalContext, /src\/a is gone; git shows it renamed to src\/b/);
  const e = tempRepo();
  put(e, rule({ id: "r_a", text: "Keep src/a as is", anchors: ["src/a"] }));
  rmSync(join(e, "src/a"), { recursive: true });
  assert.match((await post(e, `rm -rf ${e}/src/a`)).systemMessage, /⚠ 1 rule may be stale/);
});

test("a folder removed on another branch is stale only while it is gone: state only, git status clean, back after checkout main", async () => {
  const d = tempRepo();
  write(d, "src/legacy/api/x.ts");
  git(d, "add", ".");
  git(d, "commit", "-q", "-m", "legacy");
  put(d, rule({ id: "r_l", text: "Legacy API is frozen", anchors: ["src/legacy/api"], scope: { paths: ["src/legacy/api/**"] } }));
  git(d, "add", ".");
  git(d, "commit", "-q", "-m", "rules");
  git(d, "checkout", "-q", "-b", "nolegacy");
  git(d, "rm", "-rq", "src/legacy");
  git(d, "commit", "-q", "-m", "drop legacy");
  git(d, "checkout", "-q", "main");
  const file = rulesFile(d);
  git(d, "checkout", "-q", "nolegacy");
  const out = await post(d, "git checkout -q nolegacy");
  assert.match(out.systemMessage, /⚠ 1 rule may be stale/);
  assert.equal(get(d, "r_l").status, "stale");
  assert.equal(select(load(d).rules, { path: "src/legacy/api/x.ts" }).length, 0, "not recalled while stale");
  assert.equal(git(d, "status", "--short"), "");
  assert.equal(rulesFile(d), file);
  git(d, "checkout", "-q", "main"); // would fail if rules.json were dirty
  const back = await post(d, "git checkout -q main");
  assert.match(back.systemMessage, /✓ active again: Legacy API is frozen/);
  assert.equal(get(d, "r_l").status, "active");
  assert.equal(select(load(d).rules, { path: "src/legacy/api/x.ts" }).length, 1);
  assert.equal(git(d, "status", "--short"), "");
});

test("PostToolUseFailure: a failed chain after a merge is swept too, under its own event name", async () => {
  const d = tempRepo();
  put(d, until(d, "r_m", "feature/x"));
  branchWithCommit(d, "feature/x");
  sweep(d);
  git(d, "merge", "-q", "--no-ff", "-m", "Merge feature/x", "feature/x");
  const out = await send(d, postToolUseFailure, { tool_input: { command: "git merge feature/x && npm test" }, error: "Exit code 1\nnpm ERR! missing script: test" });
  assert.match(out.systemMessage, /⌛ expired/);
  assert.equal(out.hookSpecificOutput.hookEventName, "PostToolUseFailure");
  assert.match(out.hookSpecificOutput.additionalContext, /No longer applies/);
  assert.equal(get(d, "r_m").status, "expired");
});

test("a project folder inside a larger repository still has git: branch rules and renames work", () => {
  const r = tempRepo();
  write(r, "web/src/a/x.ts");
  git(r, "add", ".");
  git(r, "commit", "-q", "-m", "web");
  const d = join(r, "web");
  put(d, until(r, "r_m", "feature/x"), rule({ id: "r_a", anchors: ["src/a"] }));
  branchWithCommit(r, "feature/x");
  sweep(d);
  git(r, "merge", "-q", "--no-ff", "-m", "Merge feature/x", "feature/x");
  git(r, "mv", "web/src/a", "web/src/b");
  const { changes } = sweep(d);
  assert.deepEqual(changes.map((c) => `${c.id}:${c.to}`).sort(), ["r_a:stale", "r_m:expired"]);
  assert.match(get(d, "r_a").ended!.why, /renamed to src\/b/);
});

test("SessionStart with 200 rules and 150 until-merged branches stays under the hook budget", async () => {
  const d = tempRepo();
  const rules = [];
  for (let i = 0; i < 150; i++) rules.push(until(d, `r_b${i}`, `feature/b${i}`));
  for (let i = 0; i < 50; i++) rules.push(rule({ id: `r_a${i}`, anchors: ["src/a"] }));
  put(d, ...rules);
  for (let i = 0; i < 150; i++) {
    git(d, "switch", "-q", "-c", `feature/b${i}`);
    write(d, `b${i}.txt`);
    git(d, "add", `b${i}.txt`);
    git(d, "commit", "-q", "-m", `b${i}`);
    git(d, "switch", "-q", "main");
  }
  write(d, "later.txt"); // main moved on since the rules were saved: every branch gets the squash check
  git(d, "add", "later.txt");
  git(d, "commit", "-q", "-m", "later");
  const t = Date.now();
  const out = JSON.parse(await handle(JSON.stringify({ session_id: "s", cwd: d, source: "startup" }), sessionStart));
  const cold = Date.now() - t;
  assert.ok(out.hookSpecificOutput.additionalContext);
  assert.ok(cold < 1_500, `cold SessionStart took ${cold} ms`);
  console.log(`# SessionStart, 200 rules, 150 branches, main moved: cold ${cold} ms`);
  const t2 = Date.now();
  await handle(JSON.stringify({ session_id: "s", cwd: d, source: "startup" }), sessionStart);
  console.log(`# warm ${Date.now() - t2} ms`);
});
