// S22: evidence is labelled honestly (reminded, denied, alternative, confirmed); learned rules leave probation only on real evidence.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { load, mutate } from "../src/store/store.ts";
import { readStats } from "../src/state/stats.ts";
import { TOOLS, runTool } from "../src/mcp/tools.ts";
import { rule } from "./helpers/project.ts";
import { session } from "./helpers/session.ts";

const call = (name: string, args: Record<string, unknown>, root: string) => runTool(TOOLS.find((t) => t.name === name)!, args, root).content[0]!.text;
const add = (root: string, ...rs: ReturnType<typeof rule>[]) => mutate(root, (rules) => ({ rules: [...rules, ...rs], value: 0 }));
const block = (id: string) => rule({ id, text: "Use pnpm, not npm", scope: { commands: ["\\bnpm\\b"] }, enforce: { mode: "block" } });
const alt = (root: string, id: string) => (readStats(root)[id]?.evidence ?? []).filter((e) => e.kind === "alternative");
/** A failed Bash call: its PreToolUse, then PostToolUseFailure. */
const fail = (s: ReturnType<typeof session>, command: string, n: number) => {
  const e = { tool_use_id: `toolu_fail${n}` };
  s.pre("Bash", { command }, e);
  s.run("post-tool-use-failure", { hook_event_name: "PostToolUseFailure", tool_name: "Bash", tool_input: { command }, error: "Exit code 1\nerror: missing script: test", ...e });
};

test("S22 T1 an unrelated success after a deny is not evidence; the denial itself is counted as denied", () => {
  const s = session();
  add(s.root, block("r_p"));
  s.turn();
  assert.equal(s.cmd("npm install").pre.json.hookSpecificOutput.permissionDecision, "deny");
  s.cmd("echo hello"); // another task
  s.act("Edit", { file_path: join(s.root, "a.ts"), old_string: "a", new_string: "b" }); // another tool family
  assert.equal(alt(s.root, "r_p").length, 0);
  assert.equal(readStats(s.root).r_p!.denied, 1);
  assert.equal(readStats(s.root).r_p!.alternative, undefined);
});

test("S22 T1 a same-intent alternative counts, linked to the deny; not from another agent, not after 5 calls", () => {
  const s = session();
  add(s.root, block("r_p"));
  s.turn();
  s.cmd("npm install");
  assert.equal(s.cmd("pnpm install", { agent_id: "sub1" }).post!.json, null, "another agent");
  assert.equal(alt(s.root, "r_p").length, 0);
  const ok = s.cmd("pnpm add left-pad"); // same task (install), same agent
  assert.match(ok.post!.json.systemMessage, /rule kept/);
  assert.equal(alt(s.root, "r_p").length, 1);
  assert.match(alt(s.root, "r_p")[0]!.of!, /^d_[0-9a-f]{10}$/);
  // too late
  s.turn();
  s.cmd("npm install");
  for (let i = 0; i < 5; i++) s.cmd(`echo ${i}`);
  s.cmd("pnpm install");
  assert.equal(alt(s.root, "r_p").length, 1);
});

test("S22 T1 an alternative that still hits the rule is none", () => {
  const s = session();
  add(s.root, rule({ id: "r_p", text: "Use pnpm, not npm", scope: { commands: ["\\bnpm\\b"] }, enforce: { mode: "block" } }));
  s.turn();
  s.cmd("npm install");
  s.act("Bash", { command: "npm install" }, { tool_use_id: "x" }); // denied again: no PostToolUse
  assert.equal(alt(s.root, "r_p").length, 0);
});

test("S22 T2 two reminders do not lift probation", () => {
  const s = session();
  add(s.root, rule({ id: "r_l", text: "Use pnpm, not npm", who: "claude", probation: true, scope: { commands: ["\\bnpm\\b"] } }));
  s.turn();
  s.cmd("npm --version");
  for (let i = 0; i < 3; i++) (s.turn(), s.cmd("pnpm i"));
  assert.equal(readStats(s.root).r_l!.reminded, 3);
  assert.equal(load(s.root).rules[0]!.probation, true);
});

test("S22 T2 the lesson outcome test: Y worked twice after X failed twice (distinct failures) lifts probation, once does not", () => {
  const s = session();
  add(s.root, rule({ id: "r_l", kind: "lesson", text: "Run `npm run test:unit`; `npm test` fails here", who: "failure", probation: true, scope: { commands: ["\\bnpm test\\b"] } }));
  s.turn();
  fail(s, "npm test", 1);
  s.cmd("npm run test:unit");
  assert.equal(alt(s.root, "r_l").length, 1);
  assert.equal(load(s.root).rules[0]!.probation, true, "one is not enough");
  s.cmd("npm run test:unit"); // no failure in front of it: nothing new
  assert.equal(alt(s.root, "r_l").length, 1);
  fail(s, "npm test", 2);
  s.cmd("npm run test:unit");
  assert.equal(new Set(alt(s.root, "r_l").map((e) => e.of)).size, 2);
  assert.equal(load(s.root).rules[0]!.probation, undefined);
});

test("S22 T2 user confirmation lifts probation: update_rule confirm, or a reply that keeps the one rule just shown", () => {
  const s = session();
  add(s.root, rule({ id: "r_a", text: "Use pnpm, not npm", who: "claude", probation: true, scope: { commands: ["\\bnpm\\b"] } }), rule({ id: "r_b", text: "Never run yarn", who: "claude", probation: true, scope: { commands: ["\\byarn\\b"] } }));
  s.turn();
  s.cmd("npm --version");
  s.turn("yes, always do that");
  assert.equal(load(s.root).rules.find((r) => r.id === "r_a")!.probation, undefined);
  assert.equal(readStats(s.root).r_a!.confirmed, 1);
  // two rules shown, no reference: none; naming one: that one
  s.run("session-start", { source: "clear" }); // shown again
  s.turn();
  s.cmd("yarn --version && npm --version");
  s.turn("yes, always do that");
  assert.equal(readStats(s.root).r_b?.confirmed, undefined);
  assert.equal(load(s.root).rules.find((r) => r.id === "r_b")!.probation, true);
  s.run("session-start", { source: "clear" });
  s.turn();
  s.cmd("yarn --version && npm --version");
  s.turn("yes, always: no yarn");
  assert.equal(readStats(s.root).r_b!.confirmed, 1);
  // a go-ahead is no confirmation, and neither is a hedge
  add(s.root, rule({ id: "r_c", text: "Never run bun", who: "claude", probation: true, scope: { commands: ["\\bbun\\b"] } }));
  for (const p of ["yes, go ahead", "yes, always, but not for this one", "no, always use bun"]) (s.run("session-start", { source: "clear" }), s.turn(), s.cmd("bun --version"), s.turn(p));
  assert.equal(load(s.root).rules.find((r) => r.id === "r_c")!.probation, true);
  // update_rule confirm
  call("update_rule", { id: "r_c", confirm: true }, s.root);
  assert.equal(load(s.root).rules.find((r) => r.id === "r_c")!.probation, undefined);
  assert.equal(readStats(s.root).r_c!.confirmed, 1);
});

test("S22 T3 old stats (a single saves count) are read without crashing and are not evidence", () => {
  const s = session();
  add(s.root, rule({ id: "r_o", text: "Use pnpm, not npm", scope: { commands: ["\\bnpm\\b"] } }));
  mkdirSync(join(s.root, ".claude/memory/state"), { recursive: true });
  writeFileSync(join(s.root, ".claude/memory/state/stats.json"), JSON.stringify({ r_o: { surfaced: 3, savesTotal: 4, saves: [{ at: "2026-12-01T00:00:00Z", session: "s", how: "deny", action: "npm install" }] } }));
  const out = call("list_rules", { view: "score" }, s.root);
  assert.match(out, /r_o {2}shown 3 · reminded 0 · denied 0 · alternative 0 · confirmed 0 · broken 0/);
  s.turn(); // a write goes through the migrated file
  s.cmd("npm --version");
  assert.equal(readStats(s.root).r_o!.alternative, undefined);
  assert.equal((readStats(s.root).r_o as Record<string, unknown>).saves, undefined);
});
