import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TOOLS, runTool } from "../src/mcp/tools.ts";
import { load } from "../src/store/store.ts";
import { relativeTo } from "../src/store/paths.ts";
import { removeAtExit } from "./helpers/tmp.ts";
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
  assert.equal(partly.isError, true);
  assert.match(partly.text, /value from \.env \(DB_PASS\).*use \$DB_PASS/);
  assert.ok(!partly.text.includes(env));
  const bytes = allBytes(join(root, ".claude"));
  assert.ok(!bytes.includes(key) && !bytes.includes(env));
});

test("a short value from a deep .env is refused in remember and update_rule; the old rule stays; invalid records are scrubbed whole", () => {
  const root = tempProject();
  mkdirSync(join(root, "apps/web/config"), { recursive: true });
  writeFileSync(join(root, "apps/web/config/.env"), "SHORT_PASS=Zq9x\n");
  const refused = call("remember", { text: "Connect to the staging db with password Zq9x from now on" }, root);
  assert.equal(refused.isError, true);
  assert.match(refused.text, /SHORT/);
  assert.equal(load(root).rules.length, 0);
  call("remember", { text: "Use pnpm for installs" }, root);
  const id = load(root).rules[0]!.id;
  assert.match(call("update_rule", { id, why: "because Zq9x said so" }, root).text, /value from \.env \(SHORT_PASS\)/);
  assert.equal(load(root).rules[0]!.text, "Use pnpm for installs");
  assert.equal(load(root).rules[0]!.why, undefined);
  // a hand-edited invalid record: no field is exempt, not even id
  const f = join(root, ".claude/memory/rules.json");
  const file = JSON.parse(readFileSync(f, "utf8"));
  file.rules.push({ id: "bad Zq9x id", when: "Zq9x", status: "zz", text: "" });
  writeFileSync(f, JSON.stringify(file));
  call("remember", { text: "Never edit generated files" }, root);
  assert.ok(!allBytes(join(root, ".claude")).includes("Zq9x"));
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

test("remember on the same text merges scope: only the fields given change", () => {
  const root = tempProject();
  call("remember", { text: "Use pnpm, not npm!", why: "lockfile", paths: ["pkg/**"], commands: ["\\bnpm\\b"], expires: { type: "manual" } }, root);
  const r = call("remember", { text: "use pnpm not npm", commands: ["\\bnpm i\\b"] }, root);
  assert.match(r.text, /^already remembered, updated/);
  const rules = load(root).rules;
  assert.equal(rules.length, 1, "punctuation and case do not make a new rule");
  assert.deepEqual(rules[0]!.scope.paths, ["pkg/**"]);
  assert.deepEqual(rules[0]!.scope.commands, ["\\bnpm i\\b"]);
  assert.equal(rules[0]!.why, "lockfile");
  assert.deepEqual(rules[0]!.expires, { type: "manual" });
});

test("replaces reports unknown ids instead of claiming a replacement", () => {
  const root = tempProject();
  call("remember", { text: "Use yarn" }, root);
  const old = load(root).rules[0]!.id;
  const r = call("remember", { text: "Use pnpm", replaces: [old, "r_x"] }, root);
  assert.match(r.text, new RegExp(`Replaced: ${old}\\.`));
  assert.match(r.text, /Unknown ids, not replaced: r_x\./);
  const none = call("remember", { text: "Use bun", replaces: ["r_y"] }, root);
  assert.doesNotMatch(none.text, /Replaced:/);
  assert.match(none.text, /Unknown ids, not replaced: r_y/);
  assert.equal(load(root).rules.find((x) => x.text === "Use bun")!.supersedes, undefined);
});

test("update_rule with a secret as new text leaves the rule untouched", () => {
  const root = tempProject();
  call("remember", { text: "Use the staging API", why: "x" }, root);
  const id = load(root).rules[0]!.id;
  const key = fakeSecrets()[2]!.value;
  const r = call("update_rule", { id, text: key }, root);
  assert.equal(r.isError, true);
  assert.match(r.text, /Nothing was changed/);
  const rules = load(root).rules;
  assert.equal(rules.length, 1);
  assert.equal(rules[0]!.text, "Use the staging API");
});

test("update_rule can clear paths, tools, commands and expiry", () => {
  const root = tempProject();
  call("remember", { text: "Careful here", paths: ["src/**"], tools: ["Edit"], commands: ["\\bnpm\\b"], expires: { type: "manual" } }, root);
  const id = load(root).rules[0]!.id;
  call("update_rule", { id, paths: [], tools: [], commands: [], expires: null }, root);
  const r = load(root).rules[0]!;
  assert.equal(r.scope.paths, undefined);
  assert.equal(r.scope.tools, undefined);
  assert.equal(r.scope.commands, undefined);
  assert.equal(r.expires, undefined);
  const schema = TOOLS.find((t) => t.name === "update_rule")!.inputSchema as any;
  assert.match(schema.properties.paths.description, /empty list removes/);
  assert.match(schema.properties.expires.description, /null removes/);
});

test("paths: absolute inside the project is made relative; siblings and ../ are rejected; globs survive", () => {
  const root = tempProject();
  assert.match(call("remember", { text: "a", paths: [`${root}x/foo`] }, root).text, /outside this project/, "sibling folder sharing a name prefix");
  assert.match(call("remember", { text: "b", paths: ["src/../../x"] }, root).text, /inside the project/);
  const ok = call("remember", { text: "c", paths: [`${root}/src/gen/**`, "src/**/*.{ts,tsx}", "./lib/", "*.spec.ts", "src/a/../b/**"] }, root);
  assert.equal(ok.isError, false, ok.text);
  assert.deepEqual(load(root).rules[0]!.scope.paths, ["src/gen/**", "src/**/*.{ts,tsx}", "lib/", "*.spec.ts", "src/b/**"]);
});

test("relativeTo resolves .., rejects outside paths, and follows symlinked roots", () => {
  const root = tempProject();
  assert.equal(relativeTo(root, `${root}/src/a.ts`), "src/a.ts");
  assert.equal(relativeTo(root, `${root}/src/../lib/b.ts`), "lib/b.ts");
  assert.equal(relativeTo(root, `${root}/../etc/passwd`), undefined);
  assert.equal(relativeTo(root, `${root}x/foo`), undefined, "sibling sharing a prefix");
  assert.equal(relativeTo(root, "src/../../x"), undefined);
  assert.equal(relativeTo(root, "src/c.ts"), "src/c.ts");
  const link = `${root}-link`;
  symlinkSync(root, link);
  removeAtExit(link);
  mkdirSync(`${root}/src`, { recursive: true });
  assert.equal(relativeTo(root, `${link}/src/new.ts`), "src/new.ts", "file reached through a symlink to the root");
  assert.equal(relativeTo(link, `${root}/src/new.ts`), "src/new.ts", "root given as a symlink");
});

test("list_rules path may be absolute inside the project", () => {
  const root = tempProject();
  call("remember", { text: "Leave checkout alone", paths: ["src/pages/checkout/**"] }, root);
  assert.match(call("list_rules", { path: `${root}/src/pages/checkout/a.tsx` }, root).text, /Leave checkout alone/);
  assert.match(call("list_rules", { path: `${root}/src/lib/a.tsx` }, root).text, /No matching rules/);
});

test("remember records the anchors that exist: scope folder, paths in the text, a script; not typos", () => {
  const root = tempProject();
  mkdirSync(join(root, "src/legacy/api"), { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { "test:unit": "x" } }));
  const r = call(
    "remember",
    { text: "Keep src/legacy/api stable; never touch src/typo/x.ts", paths: ["src/legacy/api/**"], anchors: ["package.json#scripts.test:unit", "package.json#scripts.nope"] },
    root,
  );
  assert.equal(r.isError, false, r.text);
  assert.deepEqual(load(root).rules[0]!.anchors, ["package.json#scripts.test:unit", "src/legacy/api"]);
  call("remember", { text: "No anchors here" }, root);
  assert.equal(load(root).rules.find((x) => x.text === "No anchors here")!.anchors, undefined);
});
