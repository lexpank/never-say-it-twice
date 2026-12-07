// S20: command patterns are limited to a safe subset (on write and on load); the plugin's own patterns pass.
import { test } from "node:test";
import assert from "node:assert/strict";
import { patternProblem, safeRegex } from "../src/enforce/saferegex.ts";
import { mutate } from "../src/store/store.ts";
import { TOOLS, runTool } from "../src/mcp/tools.ts";
import { hits } from "../src/enforce/match.ts";
import { rule, tempProject } from "./helpers/project.ts";
import { runHook } from "./helpers/run.ts";
import { tmpDir } from "./helpers/tmp.ts";

const call = (name: string, args: Record<string, unknown>, root: string) => {
  const r = runTool(TOOLS.find((t) => t.name === name)!, args, root);
  return { text: r.content[0]!.text, isError: !!r.isError };
};
const BAD = ["(a+)+$", "(.*)*x", "(a|aa)+b", "(x+x+)+y", "(a)\\1", "(?<=abcdefghijklmnopqrstuvwxyz)x", ".*.*.*.*x", "a".repeat(201), "(a)?(b)?(c)?(d)?(e)?(f)?(g)?", "(", "(?:[a-z]*)*"];

test("S20 unsafe patterns are named, ordinary ones pass", () => {
  for (const p of BAD) assert.ok(patternProblem(p), p);
  for (const p of ["\\bnpm (install|i)\\b", "git\\s+push\\b.*--force", "(?<![\\w-])sudo(?![\\w-])", "^rm\\s+-rf\\s+/", "(?:foo)?bar{2,3}", "\\(a+\\)+"]) assert.equal(patternProblem(p), undefined, p);
  assert.equal(safeRegex("(a+)+$"), undefined);
});

test("S20 the plugin's own templates and derived patterns pass the check", async () => {
  const { forbiddenCommands, templates } = await import("../src/enforce/match.ts");
  const texts = ["Never push to main", "Don't force push to main", "Never force push", "Do not use sudo", "Never run `rm -rf /`", "Don't run npm install, use pnpm"];
  const found = texts.flatMap((t) => templates(t).flatMap((x) => x.commands ?? []));
  assert.ok(found.length >= 4);
  for (const c of found) assert.equal(patternProblem(c), undefined, c);
  void forbiddenCommands;
  const { mdRules } = await import("../src/enforce/mdrules.ts");
  const { writeFileSync } = await import("node:fs");
  const root = tempProject();
  writeFileSync(`${root}/CLAUDE.md`, texts.map((t) => `- ${t}`).join("\n") + "\n");
  const md = mdRules(root, []);
  assert.ok(md.length >= 4);
  for (const r of md) for (const c of r.scope.commands ?? []) assert.equal(patternProblem(c), undefined, c);
  const { distinguish, parseCommand } = await import("../src/learn/command.ts");
  const p = parseCommand("pnpm tset", "command not found");
  void distinguish;
  if (p?.regex) assert.equal(patternProblem(p.regex), undefined);
});

test("S20 a ReDoS pattern is refused on write and disabled on load", () => {
  const root = tempProject();
  for (const tool of ["remember", "update_rule"]) {
    const r = call(tool, tool === "remember" ? { text: "Never run foo here", commands: ["(a+)+$"] } : { id: "r_x", commands: ["(a+)+$"] }, root);
    assert.equal(r.isError, true, tool);
    assert.match(r.text, /refused: .*nested quantifiers/);
  }
  assert.equal(call("remember", { text: "Never run foo here", enforce: { mode: "block", match: { commands: ["(.*)*x"] } } }, root).isError, true);
  // a stored one (hand edit) never runs: the rule matches nothing, list_rules says why, and a long command is not stalled
  mutate(root, (rules) => ({ rules: [...rules, rule({ id: "r_redos", text: "Never run aaa", kind: "constraint", scope: { commands: ["(a+)+$"] }, enforce: { mode: "block" } })], value: 0 }));
  const evil = "a".repeat(40) + "!";
  const t = Date.now();
  assert.equal(hits(rule({ scope: { commands: ["(a+)+$"] }, enforce: { mode: "block", match: { commands: ["(a+)+$"] } } }), { tool: "Bash", command: evil }), false);
  assert.ok(Date.now() - t < 500, "no backtracking");
  const listed = call("list_rules", {}, root).text;
  assert.match(listed, /r_redos.*command pattern disabled \(.*nested quantifiers/);
  const data = tmpDir("nsit-data-");
  const out = runHook("pre-tool-use", { session_id: "s", cwd: root, tool_name: "Bash", tool_input: { command: evil }, tool_use_id: "u1" }, root, { CLAUDE_PLUGIN_DATA: data });
  assert.equal(out.code, 0);
  assert.notEqual(out.json?.hookSpecificOutput?.permissionDecision, "deny");
});
