import { test } from "node:test";
import assert from "node:assert/strict";
import { TOOLS, runTool } from "../src/mcp/tools.ts";
import { load, mutate } from "../src/store/store.ts";
import { rule, allBytes } from "./helpers/project.ts";
import { branchWithCommit, git, tempRepo } from "./helpers/repo.ts";
import { fakeSecrets } from "./helpers/fake-secrets.ts";

const call = (name: string, args: Record<string, unknown>, root: string) => {
  const r = runTool(TOOLS.find((t) => t.name === name)!, args, root);
  return { text: r.content[0]!.text, isError: !!r.isError };
};
const put = (root: string, ...rs: ReturnType<typeof rule>[]) => mutate(root, (rules) => ({ rules: [...rules, ...rs], value: null }));
const get = (root: string, id: string) => load(root).rules.find((r) => r.id === id)!;

test("check_rules runs the sweep and reports changes and the stale list", () => {
  const d = tempRepo();
  branchWithCommit(d, "feature/x");
  git(d, "merge", "-q", "--no-ff", "-m", "Merge feature/x", "feature/x");
  put(d, rule({ id: "r_m", text: "Wait for x", expires: { type: "until-merged", branch: "feature/x" } }), rule({ id: "r_s", text: "Frozen", anchors: ["src/a"] }));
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
