import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hits, matchOf } from "../src/enforce/match.ts";
import { renderTable } from "../src/enforce/actions.ts";
import { TOOLS, runTool } from "../src/mcp/tools.ts";
import { load, mutate } from "../src/store/store.ts";
import { rule, tempProject } from "./helpers/project.ts";

const call = (name: string, args: Record<string, unknown>, root: string) => {
  const r = runTool(TOOLS.find((t) => t.name === name)!, args, root);
  return { text: r.content[0]!.text, isError: !!r.isError };
};

test("S16 G3 unsupported hard rules are refused with the table; a hand-edited one enforces nothing", () => {
  const root = tempProject();
  for (const tool of ["Grep", "Glob", "WebFetch"]) {
    const r = call("remember", { text: `Never ${tool} the vendor folder`, enforce: { mode: "block", match: { tools: [tool], paths: ["vendor/**"] } } }, root);
    assert.ok(r.isError, tool);
    assert.match(r.text, new RegExp(`${tool} cannot be enforced`));
    assert.match(r.text, /\| read \| `Read` \|/);
  }
  const ok = call("remember", { text: "Do not edit vendor/", enforce: { mode: "remind" } }, root);
  assert.ok(!ok.isError, ok.text);
  const id = /\[?(r_\w+)/.exec(ok.text)![1]!;
  const u = call("update_rule", { id, enforce: { mode: "block", match: { tools: ["Grep"], paths: ["vendor/**"] } } }, root);
  assert.ok(u.isError);
  assert.match(u.text, /Grep cannot be enforced/);
  // hand edit
  mutate(root, (rules) => ({ rules: rules.map((r) => (r.id === id ? { ...r, enforce: { mode: "block" as const, match: { tools: ["Grep"], paths: ["vendor/**"] } } } : r)), value: 0 }));
  const r = load(root).rules.find((x) => x.id === id)!;
  assert.equal(matchOf(r), undefined);
  assert.equal(hits(r, { tool: "Grep", path: "vendor/a" }), false);
  assert.equal(hits(r, { tool: "Edit", path: "vendor/a" }), false);
  assert.match(call("list_rules", {}, root).text, /not enforceable: Grep/);
});

test("S16 D3 a rule can block reading a path", () => {
  const r = rule({ text: "Never read secrets/", enforce: { mode: "block", match: { tools: ["Read"], paths: ["secrets/**"] } } });
  assert.equal(hits(r, { tool: "Read", path: "secrets/a" }), true);
  assert.equal(hits(r, { tool: "Edit", path: "secrets/a" }), false);
});

test("S16 G3 the README table is the code's table", () => {
  const md = readFileSync(join(import.meta.dirname, "..", "..", "README.md"), "utf8");
  assert.equal(/<!-- enforce-table -->\n([\s\S]*?)\n<!-- \/enforce-table -->/.exec(md)?.[1], renderTable());
});
