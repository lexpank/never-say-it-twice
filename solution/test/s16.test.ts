import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { lineHash } from "../src/curate/claudemd.ts";
import { mdRules } from "../src/enforce/mdrules.ts";
import { join } from "node:path";
import { hits, matchOf } from "../src/enforce/match.ts";
import { renderTable } from "../src/enforce/actions.ts";
import { TOOLS, runTool } from "../src/mcp/tools.ts";
import { load, mutate } from "../src/store/store.ts";
import { rule, tempProject } from "./helpers/project.ts";
import { session } from "./helpers/session.ts";
import { readStats, violationCount } from "../src/state/stats.ts";
import { sweep } from "../src/lifecycle/sweep.ts";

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

test("S16 G2 a positive rule scoped to docs/** is shown but never a break; a negative path rule still escalates", () => {
  const { root, turn, act } = session();
  const pos = call("remember", { text: "Use sentence case for headings in docs/", kind: "constraint", paths: ["docs/**"] }, root);
  const neg = call("remember", { text: "Never edit docs/generated/", kind: "constraint", paths: ["docs/generated/**"] }, root);
  assert.ok(!pos.isError && !neg.isError, pos.text + neg.text);
  const rules = load(root).rules;
  const p = rules.find((r) => r.text.startsWith("Use"))!;
  const n = rules.find((r) => r.text.startsWith("Never"))!;
  assert.equal(p.enforce, undefined);
  assert.deepEqual(n.enforce?.match?.paths, ["docs/generated", "docs/generated/**"]);
  for (let i = 0; i < 4; i++) {
    turn();
    const a = act("Edit", { file_path: join(root, "docs/a.md") });
    if (i === 0) assert.match(a.pre.json.hookSpecificOutput.additionalContext, /sentence case/);
    assert.equal(a.post!.json, null);
  }
  assert.equal(violationCount(readStats(root)[p.id]), 0);
  assert.equal(load(root).rules.find((r) => r.id === p.id)!.enforce, undefined);
  const hit = () => {
    turn();
    return act("Edit", { file_path: join(root, "docs/generated/x.md") });
  };
  assert.match(hit().pre.json.hookSpecificOutput.additionalContext, /Never edit docs\/generated/);
  assert.match(hit().post!.json.systemMessage, /⚠ broke a rule/);
  assert.match(hit().post!.json.systemMessage, /⛔ now blocking/);
  assert.equal(hit().pre.json.hookSpecificOutput.permissionDecision, "deny");
});

test("S16 D2 an old scope-only constraint: a stated form is stored, none found means it only reminds", () => {
  const root = tempProject();
  mutate(root, (rules) => ({
    rules: [
      ...rules,
      rule({ id: "r_a", kind: "constraint", text: "Never edit src/gen/", scope: { paths: ["src/gen/**"] }, enforce: { mode: "block" } }),
      rule({ id: "r_b", kind: "constraint", text: "Leave checkout alone", scope: { paths: ["src/checkout/**"] }, enforce: { mode: "block" } }),
    ],
    value: 0,
  }));
  const { notes } = sweep(root);
  const [a, b] = load(root).rules;
  assert.equal(a!.enforce?.mode, "block");
  assert.deepEqual(a!.enforce?.match?.paths, ["src/gen", "src/gen/**"]);
  assert.equal(b!.enforce?.mode, "remind");
  assert.match(notes.join("\n"), /\[r_b\].*only reminds/);
  assert.equal(sweep(root).notes.length, 0);
});

// G1: a CLAUDE.md line escalated to block is an override tied to its line.
const LINE = "Use pnpm, not npm.";
function blocked(root: string, s: ReturnType<typeof session>) {
  writeFileSync(join(root, "CLAUDE.md"), `# Rules\n\n- ${LINE}\n`);
  const npm = () => {
    s.turn();
    return s.cmd("npm install lodash");
  };
  assert.match(npm().post!.json.systemMessage, /⚠ broke a rule/); // CLAUDE.md is in context from the start
  assert.match(npm().post!.json.systemMessage, /⛔ now blocking/);
  assert.equal(npm().pre.json.hookSpecificOutput.permissionDecision, "deny");
  const o = load(root).rules.find((r) => r.id.startsWith("md_"))!;
  assert.deepEqual(o.source, { file: "CLAUDE.md", line: 3, hash: lineHash(LINE) });
  return { id: o.id, npm };
}
const stored = (root: string) => JSON.parse(readFileSync(join(root, ".claude", "memory", "rules.json"), "utf8")).rules as { id: string; status: string; source?: unknown; ended?: { why: string } }[];

test("S16 G1 replacing the line with the opposite instruction ends the block; the sweep retires the override", () => {
  const s = session();
  const { id, npm } = blocked(s.root, s);
  writeFileSync(join(s.root, "CLAUDE.md"), "# Rules\n\n- Use npm, not pnpm.\n");
  const a = npm();
  assert.equal(a.pre.json?.hookSpecificOutput?.permissionDecision, undefined);
  assert.doesNotMatch(a.post!.json?.systemMessage ?? "", /broke a rule|blocking/); // the new line is only kept (🛡), not broken
  const start = s.run("session-start", { hook_event_name: "SessionStart", source: "startup" });
  assert.match(start.stdout, /expired: Use pnpm, not npm.*source line in CLAUDE\.md changed or was removed/s);
  const o = stored(s.root).find((r) => r.id === id)!;
  assert.equal(o.status, "retired");
  assert.match(o.ended!.why, /source line in CLAUDE\.md changed/);
  assert.equal(npm().pre.json?.hookSpecificOutput?.permissionDecision, undefined);
  assert.equal(violationCount(readStats(s.root)[id]), 2); // the old count stays with the old id; the new line has none of its own:
  const fresh = mdRules(s.root, load(s.root).rules);
  assert.ok(fresh.every((r) => r.id !== id));
  assert.ok(fresh.every((r) => violationCount(readStats(s.root)[r.id]) === 0));
});

test("S16 G1 deleting the line ends the block", () => {
  const s = session();
  const { id, npm } = blocked(s.root, s);
  writeFileSync(join(s.root, "CLAUDE.md"), "# Rules\n");
  assert.equal(npm().pre.json?.hookSpecificOutput?.permissionDecision, undefined);
  s.run("session-start", { hook_event_name: "SessionStart", source: "startup" });
  assert.equal(stored(s.root).find((r) => r.id === id)!.status, "retired");
});

test("S16 G1 moving the line within a file or to another loaded file keeps the block, id and count", () => {
  const s = session();
  const { id, npm } = blocked(s.root, s);
  writeFileSync(join(s.root, "CLAUDE.md"), `# Rules\n\n- Be kind.\n- Write tests.\n- ${LINE}\n`);
  assert.equal(npm().pre.json.hookSpecificOutput.permissionDecision, "deny");
  mkdirSync(join(s.root, ".claude", "rules"), { recursive: true });
  writeFileSync(join(s.root, "CLAUDE.md"), "# Rules\n");
  writeFileSync(join(s.root, ".claude", "rules", "pkg.md"), `- ${LINE.toUpperCase()}\n`);
  const d = npm();
  assert.equal(d.pre.json.hookSpecificOutput.permissionDecision, "deny");
  assert.match(d.pre.json.hookSpecificOutput.permissionDecisionReason, /broken 2× before/);
  s.run("session-start", { hook_event_name: "SessionStart", source: "startup" });
  const o = stored(s.root).find((r) => r.id === id)!;
  assert.equal(o.status, "active");
  assert.deepEqual(o.source, { file: ".claude/rules/pkg.md", line: 1, hash: lineHash(LINE) });
});

test("S16 G1 a source with a bad shape is refused by the rules policy", () => {
  const root = tempProject();
  for (const source of [{ file: "/etc/passwd", line: 1, hash: lineHash("x") }, { file: "../x.md", line: 1, hash: lineHash("x") }, { file: "CLAUDE.md", line: "3", hash: lineHash("x") }, { file: "CLAUDE.md", line: 3, hash: "XYZ" }])
    assert.throws(() => mutate(root, (rules) => ({ rules: [...rules, rule({ id: "md_x", source } as any)], value: 0 })), /bad source/);
});
