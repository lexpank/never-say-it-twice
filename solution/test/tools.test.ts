import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { TOOLS, runTool } from "../src/mcp/tools.ts";
import { load } from "../src/store/store.ts";
import { allBytes, tempProject } from "./helpers/project.ts";
import { fakeSecrets, shapelessSecret } from "./helpers/fake-secrets.ts";

const call = (name: string, args: Record<string, unknown>, root: string) => {
  const r = runTool(TOOLS.find((t) => t.name === name)!, args, root);
  return { text: r.content[0]!.text, isError: !!r.isError };
};

test("remember stores who, when, why, scope, expiry and derived topics", () => {
  const root = tempProject();
  const r = call(
    "remember",
    {
      text: "Leave src/pages/checkout alone until the redesign PR is merged",
      why: "the redesign rewrites it",
      paths: ["./src/pages/checkout/**"],
      expires: { type: "until-merged", branch: "feature/checkout-redesign" },
    },
    root,
  );
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /^remembered \[r_[a-z2-9]{8}\] Leave src\/pages\/checkout alone .* · src\/pages\/checkout\/\*\* · until feature\/checkout-redesign is merged/);
  const [rule] = load(root).rules;
  assert.equal(rule!.who, "user");
  assert.equal(rule!.why, "the redesign rewrites it");
  assert.deepEqual(rule!.scope.paths, ["src/pages/checkout/**"]);
  assert.ok(rule!.scope.topics!.includes("checkout"));
  assert.ok(Date.now() - Date.parse(rule!.when) < 60_000);
});

test("remember without why asks for one; source claude is recorded", () => {
  const root = tempProject();
  const r = call("remember", { text: "Use pnpm, not npm", source: "claude", commands: ["\\bnpm\\b"] }, root);
  assert.match(r.text, /No reason recorded\. If the user gives one, call update_rule with id r_\w+ and why\./);
  assert.equal(load(root).rules[0]!.who, "claude");
});

test("remembering the same text again updates instead of duplicating", () => {
  const root = tempProject();
  call("remember", { text: "Use pnpm, not npm." }, root);
  const r = call("remember", { text: "use pnpm,  not npm", why: "npm rewrites the lockfile" }, root);
  assert.match(r.text, /^already remembered, updated/);
  const rules = load(root).rules;
  assert.equal(rules.length, 1);
  assert.equal(rules[0]!.why, "npm rewrites the lockfile");
});

test("replaces marks older rules superseded", () => {
  const root = tempProject();
  call("remember", { text: "Use yarn" }, root);
  const old = load(root).rules[0]!.id;
  call("remember", { text: "Use pnpm", replaces: [old] }, root);
  const rules = load(root).rules;
  const o = rules.find((r) => r.id === old)!;
  const n = rules.find((r) => r.id !== old)!;
  assert.equal(o.status, "superseded");
  assert.equal(o.supersededBy, n.id);
  assert.deepEqual(n.supersedes, [old]);
});

test("input mistakes come back as readable errors, nothing stored", () => {
  const root = tempProject();
  assert.match(call("remember", {}, root).text, /text is required/);
  assert.match(call("remember", { text: "x", commands: ["(unclosed"] }, root).text, /not a valid regular expression/);
  assert.match(call("remember", { text: "x", paths: ["/etc/passwd"] }, root).text, /outside this project/);
  assert.match(call("remember", { text: "x", paths: ["../other/**"] }, root).text, /inside the project/);
  assert.match(call("remember", { text: "x", expires: { type: "date", at: "soon" } }, root).text, /date like/);
  assert.equal(load(root).rules.length, 0);
});

test("a secret is never stored; a mostly-secret rule is refused", () => {
  const root = tempProject();
  const key = fakeSecrets()[2]!.value;
  const refused = call("remember", { text: key }, root);
  assert.equal(refused.isError, true);
  assert.match(refused.text, /looked like a secret/);
  const env = shapelessSecret();
  writeFileSync(join(root, ".env"), `DB_PASS=${env}\n`);
  const partly = call("remember", { text: `Connect to staging with ${env} as the database password`, why: `see ${key}` }, root);
  assert.match(partly.text, /was removed before saving/);
  const bytes = allBytes(join(root, ".claude"));
  assert.ok(!bytes.includes(key) && !bytes.includes(env));
});

test("forget by id, by query; several matches delete nothing", () => {
  const root = tempProject();
  call("remember", { text: "Use pnpm for installs" }, root);
  call("remember", { text: "Use pnpm workspaces for packages" }, root);
  call("remember", { text: "Never edit generated files" }, root);
  const several = call("forget", { query: "pnpm" }, root);
  assert.match(several.text, /Several rules match; nothing was deleted/);
  assert.equal(load(root).rules.length, 3);
  assert.match(call("forget", { query: "generated" }, root).text, /^forgot \[r_\w+\] Never edit generated files/);
  const id = load(root).rules[0]!.id;
  call("forget", { id }, root);
  assert.equal(load(root).rules.length, 1);
  assert.equal(call("forget", { id: "r_nope" }, root).isError, true);
});

test("update_rule changes text, why and scope in place", () => {
  const root = tempProject();
  call("remember", { text: "Don't edit checkout", paths: ["src/pages/checkout/**"] }, root);
  const id = load(root).rules[0]!.id;
  const r = call("update_rule", { id, why: "redesign in progress", paths: ["src/pages/**"] }, root);
  assert.match(r.text, /^updated \[r_\w+\] Don't edit checkout · src\/pages\/\*\*/);
  const rule = load(root).rules[0]!;
  assert.equal(rule.why, "redesign in progress");
  assert.deepEqual(rule.scope.paths, ["src/pages/**"]);
  assert.equal(call("update_rule", { id: "r_nope", why: "x" }, root).isError, true);
});

test("list_rules filters by path glob and query, shows who/when/why", () => {
  const root = tempProject();
  call("remember", { text: "Leave checkout alone", why: "redesign", paths: ["src/pages/checkout/**"] }, root);
  call("remember", { text: "Tests use vitest", paths: ["**/*.test.ts"] }, root);
  call("remember", { text: "Answer in British English" }, root);
  const forCheckout = call("list_rules", { path: "src/pages/checkout/a.tsx" }, root).text;
  assert.match(forCheckout, /Leave checkout alone \(why: redesign\) — user, \d{4}-\d\d-\d\d/);
  assert.match(forCheckout, /British English/, "project-wide rules apply everywhere");
  assert.doesNotMatch(forCheckout, /vitest/);
  assert.match(call("list_rules", { path: "a/b.test.ts" }, root).text, /vitest/);
  assert.doesNotMatch(call("list_rules", { path: "a/b.test.tsx" }, root).text, /vitest/);
  assert.match(call("list_rules", { query: "english" }, root).text, /^- \[r_\w+\] Answer in British English/);
});
