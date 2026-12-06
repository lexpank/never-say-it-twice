import { test } from "node:test";
import assert from "node:assert/strict";
import { TOOLS, runTool } from "../src/mcp/tools.ts";
import { load, mutate } from "../src/store/store.ts";
import { readLife } from "../src/store/lifestate.ts";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { rule, allBytes } from "./helpers/project.ts";
import { branchWithCommit, git, tempRepo, write } from "./helpers/repo.ts";
import { fakeSecrets } from "./helpers/fake-secrets.ts";

const call = (name: string, args: Record<string, unknown>, root: string) => {
  const r = runTool(TOOLS.find((t) => t.name === name)!, args, root);
  return { text: r.content[0]!.text, isError: !!r.isError };
};
const put = (root: string, ...rs: ReturnType<typeof rule>[]) => mutate(root, (rules) => ({ rules: [...rules, ...rs], value: null }));
const get = (root: string, id: string) => load(root).rules.find((r) => r.id === id)!;

test("check_rules runs the sweep and reports changes and the stale list", () => {
  const d = tempRepo();
  put(d, rule({ id: "r_m", text: "Wait for x", expires: { type: "until-merged", branch: "feature/x", base: git(d, "rev-parse", "main") } }), rule({ id: "r_s", text: "Frozen", anchors: ["src/a"] }));
  branchWithCommit(d, "feature/x");
  call("check_rules", {}, d);
  git(d, "merge", "-q", "--no-ff", "-m", "Merge feature/x", "feature/x");
  const first = call("check_rules", {}, d);
  assert.match(first.text, /Checked 2 rules, changed:\n- \[r_m\] Wait for x: active -> expired \(feature\/x merged into main\)/);
  git(d, "mv", "src/a", "src/b");
  const second = call("check_rules", {}, d);
  assert.match(second.text, /r_s\] Frozen: active -> stale \(src\/a is gone; git shows it renamed to src\/b\)/);
  assert.match(second.text, /Ask the user whether to update or forget/);
  assert.match(call("check_rules", {}, d).text, /nothing changed/);
});

test("update_rule: status active confirms a stale rule (and it stays), retired keeps it for history", () => {
  const d = tempRepo();
  put(d, rule({ id: "r_s", anchors: ["src/a"] }), rule({ id: "r_t", anchors: ["src/a"] }));
  git(d, "mv", "src/a", "src/b");
  call("check_rules", {}, d);
  assert.equal(get(d, "r_s").status, "stale");
  const r = call("update_rule", { id: "r_s", status: "active" }, d);
  assert.equal(r.isError, false, r.text);
  assert.equal(get(d, "r_s").status, "active");
  assert.equal(get(d, "r_s").ended, undefined);
  assert.equal(get(d, "r_s").anchors, undefined, "the confirmed rule no longer waits for the missing path");
  assert.equal(readLife(d).stale["r_s"], undefined);
  call("check_rules", {}, d);
  assert.equal(get(d, "r_s").status, "active");
  call("update_rule", { id: "r_t", status: "retired" }, d);
  assert.equal(get(d, "r_t").status, "retired");
  assert.match(get(d, "r_t").ended!.why, /retired/);
  git(d, "mv", "src/b", "src/a");
  call("check_rules", {}, d);
  assert.equal(get(d, "r_t").status, "retired", "a retired rule is never reactivated");
  assert.equal(call("update_rule", { id: "r_t", status: "bogus" }, d).isError, true);
});

test("update_rule: new paths that exist clear stale; anchors replace, [] clears", () => {
  const d = tempRepo();
  put(d, rule({ id: "r_p", text: "Keep it", scope: { paths: ["src/a/**"] }, anchors: ["src/a"] }));
  git(d, "mv", "src/a", "src/b");
  call("check_rules", {}, d);
  assert.equal(get(d, "r_p").status, "stale");
  call("update_rule", { id: "r_p", paths: ["src/b/**"] }, d);
  assert.equal(get(d, "r_p").status, "active");
  assert.deepEqual(get(d, "r_p").anchors, ["src/b"]);
  call("update_rule", { id: "r_p", anchors: ["package.json#scripts.test:unit", "src/typo"] }, d);
  assert.deepEqual(get(d, "r_p").anchors, ["package.json#scripts.test:unit"]);
  call("update_rule", { id: "r_p", anchors: [] }, d);
  assert.equal(get(d, "r_p").anchors, undefined);
});

test("list_rules shows why a rule ended; a superseded rule can not be reactivated", () => {
  const d = tempRepo();
  put(d, rule({ id: "r_e", text: "Old thing", expires: { type: "date", at: "2020-01-01" } }), rule({ id: "r_old", status: "superseded", supersededBy: "r_e" }));
  call("check_rules", {}, d);
  assert.match(call("list_rules", { status: "all" }, d).text, /Old thing.*expired · 2020-01-01 has passed/);
  assert.equal(call("update_rule", { id: "r_old", status: "active" }, d).isError, true);
  assert.equal(get(d, "r_old").status, "superseded");
});

test("a secret in git's rename output never reaches rules.json or the log", () => {
  const d = tempRepo();
  const secret = fakeSecrets()[2]!.value;
  put(d, rule({ id: "r_s", anchors: ["src/a"] }));
  git(d, "mv", "src/a", `src/${secret}`);
  call("check_rules", {}, d);
  assert.equal(get(d, "r_s").status, "stale");
  assert.doesNotMatch(allBytes(`${d}/.claude`), new RegExp(secret));
});

test("remember: until-merged records base; a branch not created yet is said to be waited for", () => {
  const d = tempRepo();
  const r = call("remember", { text: "Leave src/pages/checkout alone", expires: { type: "until-merged", branch: "feature/new" } }, d);
  assert.match(r.text, /Branch feature\/new doesn't exist yet; the rule waits for it\./);
  const e = load(d).rules[0]!.expires as { base?: string };
  assert.equal(e.base, git(d, "rev-parse", "main"));
  branchWithCommit(d, "feature/there");
  assert.doesNotMatch(call("remember", { text: "Other rule on branch", expires: { type: "until-merged", branch: "feature/there" } }, d).text, /doesn't exist/);
});

test("update_rule: status active on an expired rule needs a new expires (or null); then it sticks", () => {
  const d = tempRepo();
  put(d, rule({ id: "r_e", text: "Old", status: "expired", ended: { at: "2026-01-01T00:00:00Z", why: "feature/x merged into main" }, expires: { type: "until-merged", branch: "feature/x" } }));
  const no = call("update_rule", { id: "r_e", status: "active" }, d);
  assert.equal(no.isError, true);
  assert.match(no.text, /ended \(feature\/x merged into main\).*new expires/);
  assert.equal(get(d, "r_e").status, "expired");
  const yes = call("update_rule", { id: "r_e", status: "active", expires: null }, d);
  assert.equal(yes.isError, false, yes.text);
  assert.equal(get(d, "r_e").status, "active");
  assert.equal(get(d, "r_e").expires, undefined);
  assert.equal(get(d, "r_e").ended, undefined);
  call("check_rules", {}, d);
  assert.equal(get(d, "r_e").status, "active");
});

test("update_rule: paths that do not exist do not clear stale, and the reply says what was dropped", () => {
  const d = tempRepo();
  put(d, rule({ id: "r_g", text: "Freeze src/a", scope: { paths: ["src/a/**"] }, anchors: ["src/a"] }));
  git(d, "mv", "src/a", "src/b");
  call("check_rules", {}, d);
  const typo = call("update_rule", { id: "r_g", paths: ["src/typo/**"] }, d);
  assert.match(typo.text, /Not found, so not recorded: src\/typo\./);
  assert.match(typo.text, /Still flagged stale/);
  assert.equal(get(d, "r_g").status, "stale");
  call("check_rules", {}, d);
  assert.equal(get(d, "r_g").status, "stale", "a later sweep does not clear it either");
  const anchors = call("update_rule", { id: "r_g", anchors: ["src/typo2"] }, d);
  assert.match(anchors.text, /Not found, so not recorded: src\/typo2\./);
  assert.equal(get(d, "r_g").status, "stale");
  const ok = call("update_rule", { id: "r_g", paths: ["src/b/**"] }, d);
  assert.doesNotMatch(ok.text, /Still flagged/);
  assert.equal(get(d, "r_g").status, "active");
  assert.deepEqual(get(d, "r_g").anchors, ["src/b"]);
});

test("remember: saying a stale rule again reactivates it instead of making a duplicate", () => {
  const d = tempRepo();
  write(d, "src/legacy/api/x.ts");
  call("remember", { text: "Legacy API is frozen", paths: ["src/legacy/api/**"] }, d);
  rmSync(join(d, "src/legacy"), { recursive: true });
  call("check_rules", {}, d);
  assert.equal(load(d).rules[0]!.status, "stale");
  write(d, "src/legacy/api/x.ts");
  const again = call("remember", { text: "Legacy API is frozen", paths: ["src/legacy/api/**"] }, d);
  assert.match(again.text, /^already remembered, updated/);
  assert.equal(load(d).rules.length, 1);
  assert.equal(load(d).rules[0]!.status, "active");
});

test("anchors are stored as project-relative paths; secrets and outside paths are not stored", () => {
  const d = tempRepo();
  const tok = fakeSecrets()[2]!.value;
  write(d, `keys/${tok}/x`);
  call("remember", { text: "x rule", anchors: ["./src/a/", `${d}/package.json#scripts.test:unit`, `keys/${tok}`] }, d);
  assert.deepEqual(load(d).rules[0]!.anchors, ["src/a", "package.json#scripts.test:unit"]);
  const out = call("remember", { text: "y rule", anchors: ["/etc/hosts"] }, d);
  assert.equal(out.isError, true);
  assert.match(out.text, /outside this project/);
  assert.doesNotMatch(allBytes(`${d}/.claude`), new RegExp(tok));
});

test("remember: an ignored build folder is not an anchor, so a clean does not make the rule stale", () => {
  const d = tempRepo();
  write(d, ".gitignore", "dist/\n");
  write(d, "dist/app.js");
  call("remember", { text: "Never edit dist by hand, it is generated", paths: ["dist/**"] }, d);
  assert.equal(load(d).rules[0]!.anchors, undefined);
  rmSync(join(d, "dist"), { recursive: true });
  assert.match(call("check_rules", {}, d).text, /nothing changed/);
});

test("superseding a rule records why it ended", () => {
  const d = tempRepo();
  const first = call("remember", { text: "Use npm" }, d).text.match(/\[(r_\w+)\]/)![1]!;
  call("remember", { text: "Use pnpm", replaces: [first] }, d);
  const old = get(d, first);
  assert.equal(old.status, "superseded");
  assert.match(old.ended!.why, /^replaced by r_/);
});

test("check_rules lists the notes about branches that are gone", () => {
  const d = tempRepo();
  call("remember", { text: "Wait for x", expires: { type: "until-merged", branch: "feature/x" } }, d);
  branchWithCommit(d, "feature/x");
  call("check_rules", {}, d);
  git(d, "branch", "-D", "feature/x");
  assert.match(call("check_rules", {}, d).text, /feature\/x is gone and git can't show it merged/);
  assert.equal(load(d).rules[0]!.status, "active");
  assert.equal(readFileSync(join(d, ".claude/memory/rules.json"), "utf8").includes("stale"), false);
});
