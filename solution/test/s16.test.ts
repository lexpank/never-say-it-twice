import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { findFiles, lineHash } from "../src/curate/claudemd.ts";
import { mdRules } from "../src/enforce/mdrules.ts";
import { join } from "node:path";
import { hits, matchOf } from "../src/enforce/match.ts";
import { renderTable } from "../src/enforce/actions.ts";
import { TOOLS, runTool } from "../src/mcp/tools.ts";
import { load, mutate } from "../src/store/store.ts";
import { rule, tempProject } from "./helpers/project.ts";
import { session } from "./helpers/session.ts";
import { fakeSecrets } from "./helpers/fake-secrets.ts";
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
  assert.match(notes.join("\n"), /\[r_b\].*/);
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

test("S16 G1 replacing the line with the opposite instruction ends the block; the override is only hidden here, rules.json untouched", () => {
  const s = session();
  const { id, npm } = blocked(s.root, s);
  writeFileSync(join(s.root, "CLAUDE.md"), "# Rules\n\n- Use npm, not pnpm.\n");
  const a = npm();
  assert.equal(a.pre.json?.hookSpecificOutput?.permissionDecision, undefined);
  assert.doesNotMatch(a.post!.json?.systemMessage ?? "", /broke a rule|blocking/); // the new line is only kept (🛡), not broken
  const start = s.run("session-start", { hook_event_name: "SessionStart", source: "startup" });
  assert.match(start.stdout, /expired: Use pnpm, not npm.*source line in CLAUDE\.md changed or was removed/s);
  const o = stored(s.root).find((r) => r.id === id)!;
  assert.equal(o.status, "active"); // P3: the committed rule is not retired for everyone
  assert.equal(load(s.root).rules.find((r) => r.id === id)!.status, "retired"); // hidden in this checkout
  assert.equal(npm().pre.json?.hookSpecificOutput?.permissionDecision, undefined);
  assert.equal(violationCount(readStats(s.root)[id]), 0); // Q6: a line that comes back starts over; the new line has no count of its own:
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
  assert.equal(stored(s.root).find((r) => r.id === id)!.status, "active");
  assert.equal(load(s.root).rules.find((r) => r.id === id)!.status, "retired");
  // the line is back (another branch, a revert): the same rule applies again, with no old count (Q6)
  writeFileSync(join(s.root, "CLAUDE.md"), `# Rules\n\n- ${LINE}\n`);
  const d = npm();
  assert.equal(d.pre.json.hookSpecificOutput.permissionDecision, "deny");
  assert.doesNotMatch(d.pre.json.hookSpecificOutput.permissionDecisionReason, /broken \d× before/);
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

// S16.1
test("S16.1 Q1 rewording a rule to a positive one drops the form that was read from the old text; an explicit form stays", () => {
  const root = tempProject();
  const id = (call("remember", { text: "Never edit docs/generated/", kind: "constraint" }, root).text.match(/r_\w+/) ?? [])[0]!;
  assert.equal(load(root).rules.find((r) => r.id === id)!.enforce?.derived, true);
  call("update_rule", { id, text: "Edit docs/generated/ only through make docs" }, root);
  const r = load(root).rules.find((x) => x.id === id)!;
  assert.equal(r.enforce?.match, undefined);
  assert.equal(hits(r, { tool: "Edit", path: "docs/generated/a.md" }), false);
  const id2 = (call("remember", { text: "Keep out of vendor code", kind: "constraint", enforce: { mode: "block", match: { paths: ["vendor/**"] } } }, root).text.match(/r_\w+/) ?? [])[0]!;
  call("update_rule", { id: id2, text: "Vendor code is off limits" }, root);
  assert.deepEqual(load(root).rules.find((x) => x.id === id2)!.enforce?.match?.paths, ["vendor/**"]);
});

test("S16.1 Q2 a positive or qualified wording gives no path form", () => {
  for (const t of ["Not every change to src/ needs a test", "Never write code in src/ that uses eval", "Do not modify package.json versions manually, use changesets"])
    assert.equal(matchOf({ kind: "constraint", text: t, scope: {} } as any), undefined, t);
  assert.deepEqual(matchOf({ kind: "constraint", text: "Never edit src/gen/", scope: {} } as any)?.paths, ["src/gen", "src/gen/**"]);
});

test("S16.1 Q3 migration keeps a rule whose text has a template form, and says it once for the rest", () => {
  const root = tempProject();
  mutate(root, (rules) => ({
    rules: [
      ...rules,
      rule({ id: "r_e", kind: "constraint", text: "Never commit .env files", scope: { paths: ["config/**"] }, enforce: { mode: "block" } }),
      rule({ id: "r_x", kind: "constraint", text: "Leave checkout alone", scope: { paths: ["src/checkout/**"] }, enforce: { mode: "block" } }),
      rule({ id: "r_y", kind: "constraint", text: "Leave billing alone", scope: { paths: ["src/billing/**"] }, enforce: { mode: "block" } }),
    ],
    value: 0,
  }));
  const { notes } = sweep(root);
  const [e, x, y] = load(root).rules;
  assert.equal(e!.enforce?.mode, "block");
  assert.ok(e!.enforce?.match?.paths?.includes(".env"));
  assert.equal(x!.enforce?.mode, "remind");
  assert.equal(y!.enforce?.mode, "remind");
  assert.equal(notes.length, 1);
  assert.doesNotMatch(notes[0]!, /r_e/);
});

test("S16.1 Q7 a Read-only rule is not hit by a Bash write", () => {
  const r = rule({ kind: "constraint", text: "Do not read secrets/", scope: {}, enforce: { mode: "block", match: { tools: ["Read"], paths: ["secrets/**"] } } });
  assert.equal(hits(r, { tool: "Read", path: "secrets/a" }), true);
  assert.equal(hits(r, { tool: "Bash", command: "rm secrets/a" }), false);
  assert.equal(hits({ ...r, enforce: { mode: "block", match: { paths: ["secrets/**"] } } }, { tool: "Bash", command: "rm secrets/a" }), true);
});

test("S16.1 Q5 a CLAUDE.md line in a file whose name holds a secret makes no rule", () => {
  const s = session();
  const tok = fakeSecrets().find((x) => x.kind === "github classic")!.value;
  mkdirSync(join(s.root, ".claude", "rules"), { recursive: true });
  writeFileSync(join(s.root, ".claude", "rules", `${tok}.md`), "- Use pnpm, not npm.\n");
  for (let i = 0; i < 3; i++) (s.turn(), s.cmd("npm install x"));
  assert.equal(mdRules(s.root, []).length, 0);
  assert.equal(existsSync(join(s.root, ".claude", "memory", "rules.json")), false); // nothing escalated, nothing stored
});

test("S16.1 P1 remember without a kind: a clear negative text is a constraint, a plain one stays a decision", () => {
  const root = tempProject();
  call("remember", { text: "Never ever edit docs/generated/" }, root);
  call("remember", { text: "We chose Postgres for storage" }, root);
  const [a, b] = load(root).rules;
  assert.equal(a!.kind, "constraint");
  assert.deepEqual(a!.enforce?.match?.paths, ["docs/generated", "docs/generated/**"]);
  assert.equal(b!.kind, "decision");
});

test("S16.1 P2 the root CLAUDE.md is scanned first, whatever else the repo holds", () => {
  const root = tempProject();
  for (let i = 0; i < 60; i++) {
    mkdirSync(join(root, `a${String(i).padStart(2, "0")}`), { recursive: true });
    writeFileSync(join(root, `a${String(i).padStart(2, "0")}`, "CLAUDE.md"), "- x y z\n");
  }
  writeFileSync(join(root, "CLAUDE.md"), "- Use pnpm, not npm.\n");
  mkdirSync(join(root, ".claude", "rules"), { recursive: true });
  writeFileSync(join(root, ".claude", "rules", "z.md"), "- Be kind.\n");
  const files = findFiles(root);
  assert.equal(files.length, 40);
  assert.deepEqual(files.slice(0, 2).sort(), [".claude/rules/z.md", "CLAUDE.md"]);
});

test("S16.1 P5 a backticked form is part of the line's identity", () => {
  assert.notEqual(lineHash("Never run `rm -rf /`"), lineHash("Never run `rm -rf`"));
  assert.equal(lineHash("Never run `rm -rf /`!"), lineHash("never  run `rm -rf /`"));
  assert.equal(lineHash("Use pnpm, not npm."), lineHash("use pnpm not npm"));
});
