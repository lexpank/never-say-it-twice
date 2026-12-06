import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hits } from "../src/enforce/match.ts";
import { TOOLS, runTool } from "../src/mcp/tools.ts";
import { load, mutate } from "../src/store/store.ts";
import { memoryPaths } from "../src/store/paths.ts";
import { readStats, violationCount } from "../src/state/stats.ts";
import { rule, tempProject } from "./helpers/project.ts";
import { runHook } from "./helpers/run.ts";

const call = (name: string, args: Record<string, unknown>, root: string) => {
  const r = runTool(TOOLS.find((t) => t.name === name)!, args, root);
  return { text: r.content[0]!.text, isError: !!r.isError };
};
const OWN = "mcp__plugin_never-say-it-twice_memory__";

test("T1 what counts as breaking, derived from the rule", () => {
  const checkout = rule({ kind: "constraint", text: "Leave checkout alone", scope: { paths: ["src/checkout/**"] } });
  const pnpm = rule({ text: "Use pnpm, not npm", scope: { commands: ["\\bnpm\\b"] } });
  const how = rule({ text: "Run the tests with npm run test:unit", scope: { commands: ["npm run test"] } });
  const lesson = rule({ kind: "lesson", text: "Run `pnpm test`; `npm test` fails here", scope: { commands: ["\\bnpm test\\b"] } });
  const pref = rule({ kind: "preference", text: "I prefer small commits" });
  const table: [typeof checkout, Parameters<typeof hits>[1], boolean][] = [
    [checkout, { tool: "Edit", path: "src/checkout/a.ts" }, true],
    [checkout, { tool: "Write", path: "src/other/a.ts" }, false],
    [checkout, { tool: "Read", path: "src/checkout/a.ts" }, false],
    [checkout, { tool: "Bash", command: "rm src/checkout/a.ts" }, true],
    [checkout, { tool: "Bash", command: "sed -i s/a/b/ src/checkout/a.ts" }, true],
    [checkout, { tool: "Bash", command: "echo hi > src/checkout/a.txt" }, true],
    [checkout, { tool: "Bash", command: "git checkout -- src/checkout/a.ts" }, true],
    [checkout, { tool: "Bash", command: "cat src/checkout/a.ts" }, false],
    [pnpm, { tool: "Bash", command: "npm install lodash" }, true],
    [pnpm, { tool: "Bash", command: "pnpm add lodash" }, false],
    [pnpm, { tool: "Bash", command: 'echo "do not use npm"' }, false],
    [pnpm, { tool: "Bash", command: "# npm is banned\nls" }, false],
    [pnpm, { tool: "Edit", path: "package.json" }, false],
    [how, { tool: "Bash", command: "npm run test:unit" }, false],
    [lesson, { tool: "Bash", command: "npm test" }, true],
    [pref, { tool: "Bash", command: "git commit" }, false],
  ];
  for (const [r, a, want] of table) assert.equal(hits(r, a), want, `${r.text} vs ${JSON.stringify(a)}`);
});

function session() {
  const root = tempProject();
  const data = mkdtempSync(join(tmpdir(), "nsit-data-"));
  const sid = "s1";
  const run = (event: string, payload: Record<string, unknown>) => runHook(event, { session_id: sid, cwd: root, ...payload }, root, { CLAUDE_PLUGIN_DATA: data });
  const bash = (command: string, extra: Record<string, unknown> = {}) => ({ tool_name: "Bash", tool_input: { command }, tool_response: { stdout: "ok" }, ...extra });
  return { root, run, bash };
}
const npmRule = (root: string) => mutate(root, (rules) => ({ rules: [...rules, rule({ id: "r_pnpm", text: "Use pnpm, not npm", why: "npm breaks the workspace", scope: { commands: ["\\bnpm\\b"] } })], value: 0 }));

test("T2-T4 count only after it was shown, remind every time, block at 3, deny, allow_once", () => {
  const { root, run, bash } = session();
  npmRule(root);
  const act = (cmd: string, extra: Record<string, unknown> = {}) => {
    const pre = run("pre-tool-use", { tool_name: "Bash", tool_input: { command: cmd }, ...extra });
    const post: any = pre.json?.hookSpecificOutput?.permissionDecision === "deny" ? undefined : run("post-tool-use", bash(cmd, extra));
    return { pre, post };
  };
  // first touch: the reminder arrives with the action, not counted
  let a = act("npm install lodash");
  assert.match(a.pre.json.hookSpecificOutput.additionalContext, /Use pnpm/);
  assert.equal(a.post.json, null);
  assert.equal(violationCount(readStats(root)["r_pnpm"]), 0);
  // an echo mention and a subagent that was never told: not counted
  assert.equal(act('echo "never use npm"').post.json, null);
  assert.equal(act("npm install x", { agent_id: "sub1" }).post.json, null);
  assert.equal(violationCount(readStats(root)["r_pnpm"]), 0);
  // violation 1: user sees it, the reminder now comes every time
  a = act("npm install lodash");
  assert.match(a.post.json.systemMessage, /⚠ broke a rule: Use pnpm, not npm \(1×\)/);
  assert.equal(a.post.json.hookSpecificOutput, undefined);
  a = act("npm install lodash");
  assert.match(a.pre.json.hookSpecificOutput.additionalContext, /You broke this rule before.*Use pnpm/s);
  assert.equal(a.pre.json.hookSpecificOutput.hookEventName, "PreToolUse");
  assert.match(a.post.json.systemMessage, /\(2×\)/);
  assert.equal(load(root).rules[0]!.enforce, undefined);
  // violation 3: blocked, written to rules.json
  a = act("npm install lodash");
  assert.match(a.post.json.systemMessage, /⛔ now blocking: Use pnpm, not npm \(broken 3×\)/);
  assert.equal(load(root).rules[0]!.enforce?.mode, "block");
  assert.equal(violationCount(readStats(root)["r_pnpm"]), 3);
  // a later action is denied; the working form still runs
  a = act("npm install lodash");
  assert.equal(a.pre.json.hookSpecificOutput.permissionDecision, "deny");
  assert.equal(a.pre.json.hookSpecificOutput.hookEventName, "PreToolUse");
  assert.match(a.pre.json.hookSpecificOutput.permissionDecisionReason, /Blocked by a project rule \(broken 3× before\): Use pnpm, not npm\. why: npm breaks the workspace \(user, \d{4}-\d\d-\d\d\)\..*allow_once.*r_pnpm/s);
  assert.equal(act("pnpm add lodash").pre.json, null);
  // our own tools are never denied; allow_once lets exactly one action through and it is not a violation
  const own = run("pre-tool-use", { tool_name: `${OWN}allow_once`, tool_input: { rule_id: "r_pnpm", reason: "the user said so" } });
  assert.equal(own.json.hookSpecificOutput.permissionDecision, "allow");
  a = act("npm install lodash");
  assert.equal(a.pre.json?.hookSpecificOutput?.permissionDecision, undefined);
  assert.equal(a.post.json, null);
  assert.equal(violationCount(readStats(root)["r_pnpm"]), 3);
  assert.equal(act("npm install lodash").pre.json.hookSpecificOutput.permissionDecision, "deny");
});

test("T2 a failed command counts for a lesson only", () => {
  const { root, run } = session();
  mutate(root, (rules) => ({
    rules: [...rules, rule({ id: "r_l", kind: "lesson", who: "failure", text: "Run `pnpm test`; `npm test` fails here", scope: { commands: ["\\bnpm test\\b"] } }), rule({ id: "r_n", text: "Use pnpm, not npm", scope: { commands: ["\\bnpm\\b"] } })],
    value: 0,
  }));
  const fail = { tool_name: "Bash", tool_input: { command: "npm test" }, error: "Exit code 1\nnpm ERR! missing script" };
  run("pre-tool-use", fail);
  assert.equal(run("post-tool-use-failure", fail).json?.systemMessage, undefined); // shown only in this call
  run("pre-tool-use", fail);
  const out = run("post-tool-use-failure", fail).json;
  assert.match(out.systemMessage, /broke a rule: Run `pnpm test`.*\(1×\)/);
  assert.doesNotMatch(out.systemMessage, /Use pnpm, not npm/);
  assert.equal(violationCount(readStats(root)["r_n"]), 0);
});

