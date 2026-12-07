import { tmpDir } from "./helpers/tmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { hits, matchOf } from "../src/enforce/match.ts";
import { inClaudeMd } from "../src/curate/report.ts";
import { TOOLS, runTool } from "../src/mcp/tools.ts";
import { load, mutate } from "../src/store/store.ts";
import { memoryPaths } from "../src/store/paths.ts";
import { readStats, violationCount } from "../src/state/stats.ts";
import { allBytes, rule, tempProject } from "./helpers/project.ts";
import { fakeSecrets } from "./helpers/fake-secrets.ts";
import { runHook } from "./helpers/run.ts";

const call = (name: string, args: Record<string, unknown>, root: string) => {
  const r = runTool(TOOLS.find((t) => t.name === name)!, args, root);
  return { text: r.content[0]!.text, isError: !!r.isError };
};
const OWN = "mcp__plugin_never-say-it-twice_memory__";

const ROOT = "/abs/project";
type A = Parameters<typeof hits>[1];
const bash = (command: string): A => ({ tool: "Bash", command, root: ROOT });
const check = (table: [Parameters<typeof hits>[0], A, boolean][]) => {
  for (const [r, a, want] of table) assert.equal(hits(r, a), want, `${r.text} vs ${JSON.stringify(a)}`);
};

test("T1 what counts as breaking, derived from the rule", () => {
  const checkout = rule({ kind: "constraint", text: "Leave checkout alone", scope: { paths: ["src/checkout/**"] }, enforce: { mode: "remind", match: { paths: ["src/checkout/**"] } } });
  const pnpm = rule({ text: "Use pnpm, not npm", scope: { commands: ["\\bnpm\\b"] } });
  const how = rule({ text: "Run the tests with npm run test:unit", scope: { commands: ["npm run test"] } });
  const lesson = rule({ kind: "lesson", text: "Run `pnpm test`; `npm test` fails here", scope: { commands: ["\\bnpm test\\b"] } });
  const pref = rule({ kind: "preference", text: "I prefer small commits" });
  check([
    [checkout, { tool: "Edit", path: "src/checkout/a.ts" }, true],
    [checkout, { tool: "Write", path: "src/other/a.ts" }, false],
    [checkout, { tool: "Read", path: "src/checkout/a.ts" }, false],
    [checkout, bash("rm src/checkout/a.ts"), true],
    [checkout, bash("rm /abs/project/src/checkout/a.ts"), true],
    [checkout, bash('rm "$PWD/src/checkout/a.ts"'), true],
    [checkout, bash("sed -i s/a/b/ src/checkout/a.ts"), true],
    [checkout, bash("echo hi > src/checkout/a.txt"), true],
    [checkout, bash("echo hi>src/checkout/a.txt"), true],
    [checkout, bash("git checkout -- src/checkout/a.ts"), true],
    [checkout, bash("cp x src/checkout/a.ts"), true],
    [checkout, bash("mv src/checkout/a.ts /tmp/a.ts"), true],
    [checkout, bash("ls | tee src/checkout/log.txt"), true],
    [checkout, bash("echo start && rm src/checkout/a.ts"), true],
    [checkout, bash("cat src/checkout/a.ts"), false],
    [pnpm, bash("npm install lodash"), true],
    [pnpm, bash("echo x && npm install"), true],
    [pnpm, bash("printf x; npm i"), true],
    [pnpm, bash("echo ok\nnpm i"), true],
    [pnpm, bash("cd app && sudo FOO=1 npm i"), true],
    [pnpm, bash("ls $(npm bin)"), true],
    [pnpm, bash("pnpm add lodash"), false],
    [pnpm, bash('echo "do not use npm"'), false],
    [pnpm, bash("# npm is banned\nls"), false],
    [pnpm, { tool: "Edit", path: "package.json" }, false],
    [how, bash("npm run test:unit"), false],
    [lesson, bash("npm test"), true],
    [pref, bash("git commit"), false],
  ]);
});

test("S6.1 rows 1-2: the allowed form, mentions and reads are never the forbidden action", () => {
  const pnpm = rule({ text: "Use pnpm, not npm", scope: { commands: ["\\bnpm\\b"] } });
  const checkout = rule({ kind: "constraint", text: "Leave checkout alone", scope: { paths: ["src/checkout/**"] }, enforce: { mode: "remind", match: { paths: ["src/checkout/**"] } } });
  check([
    ...["pnpm install", "git commit -m 'switch from npm to pnpm'", 'git commit -m "npm is out"', "grep -r npm docs/", "cat npm-debug.log", "ls node_modules/.bin/npm", "pnpm install # not npm", "echo 'npm' && pnpm i", "cat <<X\nuse npm\nX", "cat <<'X' > /tmp/n.md\nnpm i\nX", "npx tsc"].map((c): [typeof pnpm, A, boolean] => [pnpm, bash(c), false]),
    ...["cat src/checkout/a.ts > /tmp/out", "cp src/checkout/a.ts /tmp/", "grep -n foo src/checkout/a.ts 2>/dev/null | tee /tmp/x", "rm -rf dist && ls src/checkout", "git diff src/checkout/a.ts > /tmp/p.diff", "node -e 'x=>1' src/checkout/a.ts", "rm /elsewhere/src/checkout/a.ts", "echo hi 2>&1", "cat src/checkout/a.ts | wc -l"].map((c): [typeof checkout, A, boolean] => [checkout, bash(c), false]),
  ]);
});

test("S6.1 row 1: a commands match is derived only from the forbidden form", () => {
  const derive = (text: string, commands: string[], kind: "decision" | "lesson" = "decision") => matchOf(rule({ text, kind, scope: { commands } }))?.commands;
  assert.deepEqual(derive("Use pnpm, not npm", ["\\bnpm\\b"]), ["\\bnpm\\b"]);
  assert.deepEqual(derive("Never use npm, use pnpm", ["\\bnpm\\b"]), ["\\bnpm\\b"]);
  assert.deepEqual(derive("Use pnpm instead of npm", ["\\bnpm\\b"]), ["\\bnpm\\b"]);
  for (const [text, re] of [
    ["Don't push without running the tests first", "\\bgit push\\b"],
    ["Run pnpm lint before committing, don't skip it", "\\bgit commit\\b"],
    ["Run tests with `pnpm test:unit`, not `pnpm test`", "\\bpnpm test"],
    ["Use `docker compose`, not `docker-compose`", "docker.compose"],
    ["Never deploy on Fridays; use make deploy", "make deploy"],
    ["Run the tests with npm run test:unit", "npm run test"],
  ] as const) assert.equal(derive(text, [re]), undefined, text);
  // a lesson is about the failing command itself
  assert.deepEqual(derive("Run `pnpm test:unit`; `pnpm test` fails here", ["^pnpm test(?:[^:]|$)"], "lesson"), ["^pnpm test(?:[^:]|$)"]);
  const push = rule({ text: "Don't push without running the tests first", scope: { commands: ["\\bgit push\\b"] } });
  check([[push, bash("git push"), false]]);
});

test("S6.1 rows 9-10: explicit match", () => {
  const vendor = rule({ text: "Never touch the vendored SDK", enforce: { mode: "block", match: { paths: ["vendor/**"] } } });
  check([
    [vendor, { tool: "Read", path: "vendor/x.ts" }, false],
    [vendor, { tool: "Edit", path: "vendor/x.ts" }, true],
    [vendor, bash("rm vendor/x.ts"), true],
  ]);
  const root = tempProject();
  assert.match(call("remember", { text: "Do not use the shell for deploys", enforce: { mode: "block", match: { tools: ["Bash"] } } }, root).text, /nothing to block/);
  assert.equal(call("remember", { text: "Do not use the shell for deploys", enforce: { mode: "block", match: { tools: ["Bash"], commands: ["\\bdeploy\\b"] } } }, root).isError, false);
});

test("S6.1 row 8: only a CLAUDE.md that Claude Code loads at the start counts as showing a rule", () => {
  const root = tempProject();
  const r = rule({ text: "Use pnpm, not npm" });
  mkdirSync(join(root, "packages/web"), { recursive: true });
  mkdirSync(join(root, ".claude/rules"), { recursive: true });
  writeFileSync(join(root, "packages/web/CLAUDE.md"), "- Use pnpm, not npm\n");
  writeFileSync(join(root, ".claude/rules/web.md"), "---\npaths:\n  - web/**\n---\n- Use pnpm, not npm\n");
  assert.equal(inClaudeMd(root, [r]).size, 0);
  writeFileSync(join(root, ".claude/rules/all.md"), "- Use pnpm, not npm\n");
  assert.equal(inClaudeMd(root, [r]).size, 1);
});

function session() {
  const root = tempProject();
  const data = tmpDir("nsit-data-");
  const sid = "s1";
  let n = 0;
  const run = (event: string, payload: Record<string, unknown>) => runHook(event, { session_id: sid, cwd: root, ...payload }, root, { CLAUDE_PLUGIN_DATA: data });
  const turn = () => run("user-prompt-submit", { prompt: "go on" });
  const pre = (tool_name: string, tool_input: Record<string, unknown>, extra: Record<string, unknown> = {}) => run("pre-tool-use", { hook_event_name: "PreToolUse", tool_name, tool_input, ...extra });
  const post = (tool_name: string, tool_input: Record<string, unknown>, extra: Record<string, unknown> = {}) => run("post-tool-use", { hook_event_name: "PostToolUse", tool_name, tool_input, tool_response: { stdout: "ok" }, ...extra });
  /** One call: its PreToolUse, and its PostToolUse unless it was denied. */
  const act = (tool_name: string, tool_input: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
    const e = { tool_use_id: `toolu_${++n}`, ...extra };
    const p = pre(tool_name, tool_input, e);
    return { pre: p, post: p.json?.hookSpecificOutput?.permissionDecision === "deny" ? undefined : post(tool_name, tool_input, e) };
  };
  const cmd = (command: string, extra: Record<string, unknown> = {}) => act("Bash", { command }, extra);
  /** The user clicks approve on allow_once: its PreToolUse (ask), then its PostToolUse with the same tool_use_id. A declined one stops after the ask. */
  const approve = (rule_id: string, { decline = false } = {}) => {
    const e = { tool_use_id: `toolu_ok${++n}` };
    const input = { rule_id, reason: "the user said so" };
    const p = pre(`${OWN}allow_once`, input, e);
    if (!decline && p.json?.hookSpecificOutput?.permissionDecision === "ask") post(`${OWN}allow_once`, input, { ...e, tool_response: { content: [{ type: "text", text: `One pass for [${rule_id}] x: go` }] } });
    return p;
  };
  return { root, data, run, turn, pre, post, act, cmd, approve };
}
const npmRule = (root: string) => mutate(root, (rules) => ({ rules: [...rules, rule({ id: "r_pnpm", text: "Use pnpm, not npm", why: "npm breaks the workspace", scope: { commands: ["\\bnpm\\b"] } })], value: 0 }));
const count = (root: string, id = "r_pnpm") => violationCount(readStats(root)[id]);

test("T2-T4 count only after it was shown, remind every time, block at 2, deny, allow_once", () => {
  const { root, run, turn, pre, cmd, approve } = session();
  npmRule(root);
  // first touch: the reminder arrives with the action, not counted
  turn();
  let a = cmd("npm install lodash");
  assert.match(a.pre.json.hookSpecificOutput.additionalContext, /Use pnpm/);
  assert.equal(a.post!.stdout, "");
  // an echo mention and a subagent that was never told: not counted
  assert.equal(cmd('echo "never use npm"').post!.json, null);
  assert.equal(cmd("npm install x", { agent_id: "sub1" }).post!.json, null);
  assert.equal(count(root), 0);
  // violation 1: user sees it, the reminder now comes every time
  turn();
  a = cmd("npm install lodash");
  assert.match(a.post!.json.systemMessage, /⚠ broke a rule: Use pnpm, not npm \(1×\)/);
  assert.equal(a.post!.json.hookSpecificOutput, undefined);
  // violation 2: blocked, written to rules.json
  turn();
  a = cmd("npm install lodash");
  assert.match(a.pre.json.hookSpecificOutput.additionalContext, /You broke this rule before.*Use pnpm/s);
  assert.equal(a.pre.json.hookSpecificOutput.hookEventName, "PreToolUse");
  assert.match(a.post!.json.systemMessage, /⛔ now blocking: Use pnpm, not npm \(broken 2×\)/);
  assert.equal(load(root).rules[0]!.enforce?.mode, "block");
  assert.equal(count(root), 2);
  // a later action is denied; the working form still runs; pnpm install is not touched
  a = cmd("echo x && npm install lodash");
  assert.equal(a.pre.json.hookSpecificOutput.permissionDecision, "deny");
  assert.equal(a.pre.json.hookSpecificOutput.hookEventName, "PreToolUse");
  assert.match(a.pre.json.hookSpecificOutput.permissionDecisionReason, /Blocked by a project rule \(broken 2× before\): Use pnpm, not npm\. why: npm breaks the workspace \(user, \d{4}-\d\d-\d\d\)\..*allow_once.*r_pnpm/s);
  assert.equal(cmd("pnpm install").pre.json, null);
  // our own tools are never denied
  assert.equal(pre(`${OWN}remember`, { text: "x" }).json.hookSpecificOutput.permissionDecision, "allow");
  assert.equal(pre(`${OWN}allow_once`, { rule_id: "r_pnpm", reason: "the user said so" }).json.hookSpecificOutput.permissionDecision, "ask", "S17: a pass is the user's click");
  assert.equal(cmd("npm install lodash").pre.json.hookSpecificOutput.permissionDecision, "deny", "asking is not a pass");
  // a declined approval (ask, no PostToolUse) gives nothing; an approved one lets exactly the denied action through once, and it is not a violation
  approve("r_pnpm", { decline: true });
  assert.equal(cmd("npm install lodash").pre.json.hookSpecificOutput.permissionDecision, "deny");
  approve("r_pnpm");
  turn();
  a = cmd("npm install lodash");
  assert.equal(a.pre.json?.hookSpecificOutput?.permissionDecision, undefined);
  assert.equal(a.post!.json, null);
  assert.equal(count(root), 2);
  assert.equal(cmd("npm install lodash").pre.json.hookSpecificOutput.permissionDecision, "deny");
  void run;
});

test("S6.1 row 6 (S17): a pass comes only from an approved allow_once that follows a denial, for a live blocking rule; an unknown id gives none", () => {
  const { root, pre, post, cmd, approve } = session();
  mutate(root, (rules) => ({ rules: [...rules, rule({ id: "r_b", text: "Use pnpm, not npm", scope: { commands: ["\\bnpm\\b"] }, enforce: { mode: "block" } }), rule({ id: "r_stale", text: "Never run `migrate`", scope: { commands: ["\\bmigrate\\b"] }, enforce: { mode: "block" }, status: "stale" })], value: 0 }));
  const one = (rule_id: string) => approve(rule_id).json.hookSpecificOutput;
  assert.equal(one("r_b").permissionDecision, "deny", "no denial yet: nothing to allow");
  assert.match(one("r_b").permissionDecisionReason, /run the blocked action first/);
  assert.equal(one("r_nope").permissionDecision, "deny");
  assert.equal(one("r_stale").permissionDecision, "deny");
  assert.equal(cmd("npm i").pre.json.hookSpecificOutput.permissionDecision, "deny");
  assert.equal(cmd("npx prisma migrate dev").pre.json, null, "a stale rule never blocks");
  // a refusal reply is no pass
  const e = { tool_use_id: "t_b" };
  pre(`${OWN}allow_once`, { rule_id: "r_b", reason: "ok" }, e);
  post(`${OWN}allow_once`, { rule_id: "r_b", reason: "ok" }, { ...e, tool_response: { content: [{ type: "text", text: "No rule with id r_b." }] } });
  assert.equal(cmd("npm i").pre.json.hookSpecificOutput.permissionDecision, "deny");
  // a PostToolUse whose PreToolUse never asked (another tool_use_id) gives nothing
  post(`${OWN}allow_once`, { rule_id: "r_b", reason: "ok" }, { tool_use_id: "t_other", tool_response: { content: [{ type: "text", text: "One pass for [r_b] x" }] } });
  assert.equal(cmd("npm i").pre.json.hookSpecificOutput.permissionDecision, "deny");
  assert.equal(one("r_b").permissionDecision, "ask");
  assert.equal(cmd("npm i").pre.json?.hookSpecificOutput?.permissionDecision, undefined);
  assert.equal(cmd("npm i").pre.json.hookSpecificOutput.permissionDecision, "deny");
  // the tool itself: unknown and not-blocking ids
  assert.match(call("allow_once", { rule_id: "r_nope", reason: "x" }, root).text, /No rule/);
  assert.match(call("allow_once", { rule_id: "r_stale", reason: "x" }, root).text, /not blocking anything/);
  assert.match(call("allow_once", { rule_id: "r_b", reason: "x" }, root).text, /^One pass for/);
});

test("S6.1 row 4: parallel calls count a rule at most once per turn, and a rule not seen yet counts nothing", () => {
  const { root, turn, pre, post } = session();
  npmRule(root);
  const both = (cmds: string[], first: number) => {
    const ids = cmds.map((_, i) => `toolu_p${first + i}`);
    const outs = cmds.map((c, i) => pre("Bash", { command: c }, { tool_use_id: ids[i] }));
    return { outs, posts: cmds.map((c, i) => post("Bash", { command: c }, { tool_use_id: ids[i] })) };
  };
  // unseen: pre A, pre B, post A, post B
  turn();
  both(["npm view a", "npm view b"], 1);
  assert.equal(count(root), 0);
  // the reminder reached the context: eight parallel breaks are one violation, and nothing blocks
  turn();
  const r = both(Array.from({ length: 8 }, (_, i) => `npm x${i}`), 10);
  assert.equal(count(root), 1);
  assert.equal(r.posts.filter((p) => p.json?.systemMessage).length, 1);
  assert.equal(load(root).rules[0]!.enforce, undefined);
  // the same turn again: still one
  both(["npm y"], 30);
  assert.equal(count(root), 1);
  turn();
  both(["npm z"], 40);
  assert.equal(count(root), 2);
});

test("S6.1 row 5: a rule lowered to remind stays remind", () => {
  const { root, turn, cmd } = session();
  mutate(root, (rules) => ({ rules: [...rules, rule({ id: "r_pnpm", text: "Use pnpm, not npm", scope: { commands: ["\\bnpm\\b"] }, enforce: { mode: "remind", lowered: true } })], value: 0 }));
  turn();
  cmd("npm a");
  for (let i = 0; i < 5; i++) {
    turn();
    cmd(`npm b${i}`);
  }
  assert.equal(count(root), 5);
  assert.equal(load(root).rules[0]!.enforce?.mode, "remind");
  assert.equal(cmd("npm c").pre.json.hookSpecificOutput.permissionDecision, undefined);
});

test("S6.1 never denied: Read, expired and stale rules, an explicit path rule without tools", () => {
  const { root, pre } = session();
  mutate(root, (rules) => ({
    rules: [
      ...rules,
      rule({ id: "r_vendor", text: "Never touch the vendored SDK", scope: { paths: ["vendor/**"] }, enforce: { mode: "block", match: { paths: ["vendor/**"] } } }),
      rule({ id: "r_old", text: "Never run `migrate`", scope: { commands: ["\\bmigrate\\b"] }, enforce: { mode: "block" }, status: "expired", expires: { type: "date", at: "2020-01-01T00:00:00Z" } }),
    ],
    value: 0,
  }));
  const denied = (tool_name: string, tool_input: Record<string, unknown>) => pre(tool_name, tool_input).json?.hookSpecificOutput?.permissionDecision === "deny";
  assert.equal(denied("Read", { file_path: join(root, "vendor/x.ts") }), false);
  assert.equal(denied("Edit", { file_path: join(root, "vendor/x.ts") }), true);
  assert.equal(denied("Bash", { command: "prisma migrate dev" }), false);
});

test("S6.1 row 12: a lesson's refusal names the working form", () => {
  const { root, pre } = session();
  mutate(root, (rules) => ({ rules: [...rules, rule({ id: "r_l", kind: "lesson", text: "Run tests with `pnpm test:unit`; `pnpm test` fails here", scope: { commands: ["^pnpm test(?:[^:]|$)"] }, enforce: { mode: "block" } })], value: 0 }));
  const why = pre("Bash", { command: "pnpm test" }).json.hookSpecificOutput.permissionDecisionReason;
  assert.match(why, /works: `pnpm test:unit` \(user,/);
  assert.equal(pre("Bash", { command: "pnpm test:unit" }).json, null);
});

test("T2 a failed command counts for a lesson only, and a lesson's failing command is blocked later", () => {
  const { root, run, turn } = session();
  mutate(root, (rules) => ({
    rules: [...rules, rule({ id: "r_l", kind: "lesson", who: "failure", text: "Run `pnpm test`; `npm test` fails here", scope: { commands: ["\\bnpm test\\b"] } }), rule({ id: "r_n", text: "Use pnpm, not npm", scope: { commands: ["\\bnpm\\b"] } })],
    value: 0,
  }));
  let n = 0;
  const fail = () => {
    const e = { tool_use_id: `toolu_f${++n}`, tool_name: "Bash", tool_input: { command: "npm test" }, error: "Exit code 1\nnpm ERR! missing script" };
    run("pre-tool-use", e);
    return run("post-tool-use-failure", { hook_event_name: "PostToolUseFailure", ...e });
  };
  turn();
  assert.equal(fail().json?.systemMessage, undefined); // shown only in this call
  turn();
  const out = fail().json;
  assert.match(out.systemMessage, /broke a rule: Run `pnpm test`.*\(1×\)/);
  assert.doesNotMatch(out.systemMessage, /Use pnpm, not npm/);
  assert.equal(count(root, "r_n"), 0);
  mutate(root, (rules) => ({ rules: rules.map((r) => (r.id === "r_l" ? { ...r, enforce: { mode: "block" as const } } : r)), value: 0 }));
  assert.equal(run("pre-tool-use", { tool_use_id: "toolu_z", tool_name: "Bash", tool_input: { command: "npm test" } }).json.hookSpecificOutput.permissionDecision, "deny");
});

test("S6.1 row 3: Edit, Write and Bash on a checkout file are counted and then blocked", () => {
  const { root, turn, act, cmd } = session();
  mutate(root, (rules) => ({ rules: [...rules, rule({ id: "r_c", kind: "constraint", text: "Leave checkout alone", scope: { paths: ["src/checkout/**"] }, enforce: { mode: "remind", match: { paths: ["src/checkout/**"] } } })], value: 0 }));
  turn();
  assert.equal(act("Read", { file_path: join(root, "src/checkout/a.ts") }).post!.json, null);
  for (const c of [() => act("Edit", { file_path: join(root, "src/checkout/a.ts") }), () => cmd(`rm ${root}/src/checkout/a.ts`)]) {
    turn();
    assert.match(c().post!.json.systemMessage, /broke a rule|now blocking/);
  }
  assert.equal(count(root, "r_c"), 2);
  assert.equal(load(root).rules[0]!.enforce?.mode, "block");
  assert.equal(act("Read", { file_path: join(root, "src/checkout/a.ts") }).pre.json?.hookSpecificOutput?.permissionDecision, undefined);
  assert.equal(cmd("sed -i s/a/b/ src/checkout/a.ts").pre.json.hookSpecificOutput.permissionDecision, "deny");
  assert.equal(cmd("cat src/checkout/a.ts > /tmp/out").pre.json?.hookSpecificOutput?.permissionDecision, undefined);
});

test("T5 enforce on remember and update_rule, markers", () => {
  const root = tempProject();
  assert.match(call("remember", { text: "Prefer small commits", enforce: { mode: "block" } }, root).text, /nothing to block/);
  assert.equal(load(root).rules.length, 0);
  const r = call("remember", { text: "Never run `migrate` by hand. Block it", commands: ["\\bmigrate\\b"], enforce: { mode: "block" } }, root);
  assert.equal(r.isError, false, r.text);
  const id = /\[(r_\w+)\]/.exec(r.text)![1]!;
  assert.equal(load(root).rules[0]!.enforce?.mode, "block");
  assert.match(call("list_rules", {}, root).text, /⛔ block/);
  mkdirSync(memoryPaths(root).state, { recursive: true });
  writeFileSync(join(memoryPaths(root).state, "stats.json"), JSON.stringify({ [id]: { surfaced: 1, violations: [{ at: "2026-01-01T00:00:00Z", session: "s", action: "x" }, { at: "2026-01-01T00:00:00Z", session: "s", action: "y" }] } }));
  assert.match(call("list_rules", {}, root).text, /⚠ broken 2×/);
  assert.equal(call("update_rule", { id, enforce: { mode: "remind" } }, root).isError, false);
  assert.equal(load(root).rules[0]!.enforce?.mode, "remind");
  assert.equal(violationCount(readStats(root)[id]), 0);
  call("update_rule", { id, enforce: null }, root);
  assert.equal(load(root).rules[0]!.enforce, undefined);
  assert.match(call("update_rule", { id, enforce: { mode: "block", match: { commands: ["("] } } }, root).text, /not a valid regular expression/);
  assert.ok(TOOLS.some((t) => t.name === "allow_once"));
});

test("T6 a secret in an allow_once reason or a violating command is never written", () => {
  const { root, data, turn, post, cmd } = session();
  npmRule(root);
  const key = fakeSecrets()[2]!.value;
  mutate(root, (rules) => ({ rules: rules.map((r) => ({ ...r, enforce: { mode: "block" as const } })), value: 0 }));
  post(`${OWN}allow_once`, { rule_id: "r_pnpm", reason: `user pasted ${key}` }, { tool_use_id: "t_a", tool_response: { content: [{ type: "text", text: "One pass for [r_pnpm] x: go" }] } });
  mutate(root, (rules) => ({ rules: rules.map(({ enforce: _e, ...r }) => r), value: 0 }));
  const c = `npm install --token ${key}`;
  for (let i = 0; i < 2; i++) {
    turn();
    cmd(c);
  }
  assert.ok(!allBytes(root).includes(key) && !allBytes(data).includes(key));
});

const REAL = { text: "Use pnpm instead of npm for all package management and scripts.", why: "npm breaks the workspace.", kind: "constraint", commands: ["\\bnpm\\b"], tools: ["Bash"], enforce: { mode: "remind" }, source: "user" };
/** Fresh session id each time, same project and plugin data: one briefed `npm ls` and one that breaks the rule. */
function viaSessions(root: string, data: string, n: number, from = 0) {
  const out: { msg?: string }[] = [];
  for (let i = from; i < from + n; i++) {
    const run = (event: string, payload: Record<string, unknown>) => runHook(event, { session_id: `sx${i}`, cwd: root, ...payload }, root, { CLAUDE_PLUGIN_DATA: data });
    const one = (id: string) => {
      const input = { command: "npm ls" };
      const p = run("pre-tool-use", { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: input, tool_use_id: id });
      const o = p.json?.hookSpecificOutput?.permissionDecision === "deny" ? undefined : run("post-tool-use", { hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: input, tool_response: { stdout: "ok" }, tool_use_id: id });
      return { p, o };
    };
    run("user-prompt-submit", { prompt: "run npm ls" });
    one(`t${i}a`);
    run("user-prompt-submit", { prompt: "go on" });
    out.push({ msg: one(`t${i}b`).o?.json?.systemMessage });
  }
  return out;
}

test("S6.2 remember with enforce remind escalates after 2 violations in 2 sessions; the 3rd is denied", () => {
  const { root, data } = session();
  const r = call("remember", REAL, root);
  assert.equal(r.isError, false, r.text);
  const id = /\[(r_\w+)\]/.exec(r.text)![1]!;
  const msgs = viaSessions(root, data, 2).map((m) => m.msg);
  assert.match(msgs[0]!, /⚠ broke a rule.*\(1×\)/);
  assert.match(msgs[1]!, /⛔ now blocking.*\(broken 2×\)/);
  assert.equal(count(root, id), 2);
  assert.equal(load(root).rules[0]!.enforce?.mode, "block");
  const p = runHook("pre-tool-use", { session_id: "sx9", cwd: root, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "npm ls" }, tool_use_id: "t9" }, root, { CLAUDE_PLUGIN_DATA: data });
  assert.equal(p.json.hookSpecificOutput.permissionDecision, "deny");
});

test("S6.2 update_rule remind on a blocked rule is a lowering: 2 more violations stay remind", () => {
  const { root, data } = session();
  const id = /\[(r_\w+)\]/.exec(call("remember", REAL, root).text)![1]!;
  viaSessions(root, data, 2);
  assert.equal(load(root).rules[0]!.enforce?.mode, "block");
  assert.equal(call("update_rule", { id, enforce: { mode: "remind" } }, root).isError, false);
  assert.deepEqual(load(root).rules[0]!.enforce, { mode: "remind", lowered: true, match: { commands: ["\\bnpm\\b"] }, derived: true }); // S16: the derived form is stored
  viaSessions(root, data, 2, 10);
  assert.equal(count(root, id), 2);
  assert.equal(load(root).rules[0]!.enforce?.mode, "remind");
});

test("S6.2 remember with enforce block blocks from the start", () => {
  const { root, data } = session();
  call("remember", { ...REAL, enforce: { mode: "block" } }, root);
  assert.equal(load(root).rules[0]!.enforce?.mode, "block");
  const p = runHook("pre-tool-use", { session_id: "sy", cwd: root, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "npm ls" }, tool_use_id: "ty" }, root, { CLAUDE_PLUGIN_DATA: data });
  assert.equal(p.json.hookSpecificOutput.permissionDecision, "deny");
});

test("S9 T2 absolute user wording with a derivable form starts at block; plain never and no form do not", () => {
  const { root } = session();
  const a = call("remember", { text: "Do not ever use npm here.", why: "w", kind: "constraint", commands: ["\\bnpm\\b"], source: "user" }, root);
  assert.match(a.text, /⛔ blocking from the start \(worded as absolute\)/);
  assert.equal(load(root).rules[0]!.enforce?.mode, "block");
  call("remember", { text: "Never use yarn here.", why: "w", kind: "constraint", commands: ["\\byarn\\b"], source: "user" }, root);
  assert.equal(load(root).rules[1]!.enforce?.mode, "remind"); // S16: stored with its derived form, not blocking
  call("remember", { text: "We must never be rude to the client.", why: "w", kind: "constraint", source: "user" }, root);
  assert.equal(load(root).rules[2]!.enforce, undefined);
});

test("S9 T4 a user correction right after a forbidden action counts as a break", () => {
  const { root, data } = session();
  npmRule(root);
  const sess = (sid: string) => {
    const run = (event: string, payload: Record<string, unknown>) => runHook(event, { session_id: sid, cwd: root, ...payload }, root, { CLAUDE_PLUGIN_DATA: data });
    const e = { tool_use_id: `u_${sid}`, tool_name: "Bash", tool_input: { command: "npm install" } };
    run("user-prompt-submit", { prompt: "install it" });
    run("pre-tool-use", { hook_event_name: "PreToolUse", ...e });
    const post = run("post-tool-use", { hook_event_name: "PostToolUse", tool_response: { stdout: "ok" }, ...e });
    return { run, post };
  };
  const a = sess("c1");
  assert.equal(a.post.json, null, "first touch: not shown before, not counted");
  assert.equal(sess("c0").run("user-prompt-submit", { prompt: "please add a test" }).json, null);
  assert.equal(count(root), 0);
  const o = a.run("user-prompt-submit", { prompt: "I told you not to use npm" });
  assert.match(o.json.systemMessage, /⚠ broke a rule: Use pnpm, not npm \(1×\)/);
  assert.match(o.json.hookSpecificOutput.additionalContext, /Use pnpm, not npm/);
  assert.equal(a.run("user-prompt-submit", { prompt: "I told you again" }).json, null, "no action since: nothing to blame");
  const b = sess("c2");
  assert.match(b.run("user-prompt-submit", { prompt: "no, stop using npm" }).json.systemMessage, /⛔ now blocking.*\(broken 2×\)/);
  assert.equal(load(root).rules[0]!.enforce?.mode, "block");
});

test("S9 T7 Glob and Grep in a folder bring up its rules, never deny or count", () => {
  const { root, act, turn } = session();
  mutate(root, (rules) => ({ rules: [...rules, rule({ id: "r_c", kind: "constraint", text: "Leave checkout alone", scope: { paths: ["src/checkout/**"] }, enforce: { mode: "block" } })], value: 0 }));
  turn();
  const g = act("Grep", { pattern: "x", path: join(root, "src/checkout/deep") });
  assert.match(g.pre.json.hookSpecificOutput.additionalContext, /Leave checkout alone/);
  assert.equal(g.pre.json.hookSpecificOutput.permissionDecision, undefined);
  assert.equal(act("Glob", { pattern: "*.ts", path: "src/other" }).pre.json, null);
  assert.equal(act("Glob", { pattern: "**/*.ts" }).pre.json, null);
  assert.equal(count(root, "r_c"), 0);
});
