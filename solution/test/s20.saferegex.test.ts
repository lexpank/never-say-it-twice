// S20: command patterns are limited to a safe subset (on write and on load); the plugin's own patterns pass.
import { test } from "node:test";
import assert from "node:assert/strict";
import { heuristicProblem, LINEAR, patternProblem, safeRegex } from "../src/enforce/saferegex.ts";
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
const BAD = ["(a)\\1", "(?=a)b", "(?!a)b", "(?<n>a)\\k<n>", "a".repeat(201), "("];

test("S20 patterns that cannot run in linear time are named; ordinary ones and the idioms of L1 pass", () => {
  assert.ok(LINEAR, "the tests run on the linear engine");
  for (const p of BAD) assert.ok(patternProblem(p), p);
  assert.match(patternProblem("npm(?![\\w-])")!, /lookahead or a backreference/);
  for (const p of ["\\bnpm (install|i)\\b", "git\\s+push\\b.*--force", "(?<![\\w-])sudo(?:[^\\w-]|$)", "^rm\\s+-rf\\s+/", "(?:foo)?bar{2,3}", "\\(a+\\)+", "git\\s+(?:push|commit)(?:\\s+-\\w+)*\\s+--no-verify", "(?:\\w+=\\S+\\s+)*npm\\b", "(a+)+$"]) assert.equal(patternProblem(p), undefined, p);
  assert.equal(safeRegex("(?=a)b"), undefined);
});

test("S20 H2: the reviewer's ReDoS cases finish in under 50 ms or are refused", () => {
  const cases: [string, string][] = [["(a|a)*$", "a".repeat(30) + "!"], ["(?:\\w\\w?)+$", "a".repeat(5000) + "!"], ["(?:a?a?)+b", "a".repeat(5000)], ["\\w*\\w*\\w*\\w*\\w*\\w*!", "a".repeat(5000)], [".*.*.*Z", "a".repeat(2000)], ["[\\s\\S]*?[\\s\\S]*?[\\s\\S]*?Z", "a".repeat(2000)], ["\\S+\\S+\\S+\\S+!", "a".repeat(2000)], ["(?:\\s+\\S+)*(?:\\s+\\S+)*(?:\\s+\\S+)*Q", " a".repeat(1000)], ["\\bgit\\b.*\\bpush\\b.*--force", "git push ".repeat(900)]];
  for (const [p, subject] of cases) {
    const re = safeRegex(p);
    if (!re) continue;
    const t = performance.now();
    re.test(subject);
    assert.ok(performance.now() - t < 50, `${p}: ${(performance.now() - t).toFixed(0)} ms`);
  }
});

test("S20 H2 fallback (no linear engine): nested and stacked quantifiers are refused, the plugin's own forms and plain patterns pass", () => {
  for (const p of ["(a+)+$", "(?:\\w\\w?)+$", "(?:a?a?)+b", "(a|aa)+b", "\\S*\\S*\\S*!", ".*.*.*x", "(a)\\1", "[\\s\\S]*x[^a]*y[\\s\\S]*"]) assert.ok(heuristicProblem(p), p);
  for (const p of ["\\bgit\\b.*\\bpush\\b.*--force", "git\\s+(?:push|commit)\\s+--no-verify", "npm\\s+(?:i|install)\\b", "(?:foo)?bar{2,3}", "^rm\\s+-rf\\s+/"]) assert.equal(heuristicProblem(p), undefined, p);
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
    const r = call(tool, tool === "remember" ? { text: "Never run foo here", commands: ["foo(?=bar)"] } : { id: "r_x", commands: ["foo(?=bar)"] }, root);
    assert.equal(r.isError, true, tool);
    assert.match(r.text, /refused: .*lookahead or a backreference/);
  }
  assert.equal(call("remember", { text: "Never run foo here", enforce: { mode: "block", match: { commands: ["foo(?=bar)"] } } }, root).isError, true);
  // a stored one (hand edit) never runs: the rule matches nothing, list_rules says why, and a long command is not stalled
  mutate(root, (rules) => ({ rules: [...rules, rule({ id: "r_redos", text: "Never run aaa", kind: "constraint", scope: { commands: ["foo(?=bar)"] }, enforce: { mode: "block" } })], value: 0 }));
  const evil = "foobar";
  const t = Date.now();
  assert.equal(hits(rule({ scope: { commands: ["foo(?=bar)"] }, enforce: { mode: "block", match: { commands: ["foo(?=bar)"] } } }), { tool: "Bash", command: evil }), false);
  assert.ok(Date.now() - t < 500, "no backtracking");
  const listed = call("list_rules", {}, root).text;
  assert.match(listed, /r_redos.*command pattern disabled \(.*lookahead or a backreference/);
  const data = tmpDir("nsit-data-");
  const out = runHook("pre-tool-use", { session_id: "s", cwd: root, tool_name: "Bash", tool_input: { command: evil }, tool_use_id: "u1" }, root, { CLAUDE_PLUGIN_DATA: data });
  assert.equal(out.code, 0);
  assert.notEqual(out.json?.hookSpecificOutput?.permissionDecision, "deny");
});

test("S20.1 H4: recall and the prompt hook run patterns on capped pieces: a long command or prompt is cut at separators and clipped", async () => {
  const { testCapped, MAX_SUBJECT } = await import("../src/enforce/saferegex.ts");
  const re = safeRegex("npm\\s+install")!;
  assert.equal(testCapped(re, "x".repeat(MAX_SUBJECT * 3) + "; npm install"), true, "a piece after a separator is still seen");
  assert.equal(testCapped(re, "x".repeat(MAX_SUBJECT * 3) + " npm install"), false, "text past the clip in one piece is not");
  const { select } = await import("../src/recall/select.ts");
  const r = rule({ kind: "constraint", scope: { commands: ["\\bgit\\b.*\\bpush\\b.*--force"] } });
  const t = Date.now();
  assert.equal(select([r], { tool: "Bash", command: "git push x ".repeat(20_000) }).length, 0);
  assert.equal(select([r], { tool: "Bash", command: "git push x ".repeat(20_000) + "; git push --force" }).length, 1);
  assert.ok(Date.now() - t < 500, `took ${Date.now() - t} ms`);
});

test("S20.1 L3: a learned pattern the store would refuse is not suggested; a long backticked CLAUDE.md command still becomes a rule, disabled and named in list_rules", async () => {
  const { parseCommand } = await import("../src/learn/command.ts");
  assert.equal(parseCommand("npm run " + "x".repeat(250), "command not found")?.regex, undefined);
  assert.ok(parseCommand("npm run build", "command not found")?.regex);
  const root = tempProject();
  const { writeFileSync } = await import("node:fs");
  const long = "./scripts/" + "a".repeat(220) + ".sh";
  writeFileSync(`${root}/CLAUDE.md`, `- Never run \`${long}\`\n`);
  const listed = call("list_rules", {}, root).text;
  assert.match(listed, /md_\w+.*command pattern disabled \(longer than 200 characters\)/);
});
