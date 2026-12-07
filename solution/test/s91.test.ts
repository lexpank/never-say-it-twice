import { tmpDir } from "./helpers/tmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { forbiddenCommands, hits } from "../src/enforce/match.ts";
import { mdRules } from "../src/enforce/mdrules.ts";
import { corrected } from "../src/hooks/prompt.ts";
import { detect } from "../src/capture/phrases.ts";
import { TOOLS, runTool } from "../src/mcp/tools.ts";
import { load, mutate } from "../src/store/store.ts";
import { readStats, updateStats, violationCount } from "../src/state/stats.ts";
import { rule, tempProject } from "./helpers/project.ts";
import { runHook } from "./helpers/run.ts";

const call = (name: string, args: Record<string, unknown>, root: string) => {
  const r = runTool(TOOLS.find((t) => t.name === name)!, args, root);
  return { text: r.content[0]!.text, isError: !!r.isError };
};
const project = (md: string) => {
  const root = tempProject();
  writeFileSync(join(root, "CLAUDE.md"), md);
  return root;
};
const derived = (md: string) => mdRules(project(md), []).map((r) => r.scope);

test("S9.1 F1/F4 'do X' lines do not ban X", () => {
  const npm = ["(?<![\\w-])npm(?:[^\\w-]|$)"];
  const pnpm = ["\\bpnpm\\b"];
  assert.deepEqual(forbiddenCommands("Don't forget to run `pnpm lint`", ["pnpm lint"]), []);
  assert.deepEqual(forbiddenCommands("Don't ever forget to run `pnpm lint`", ["pnpm lint"]), []);
  assert.deepEqual(forbiddenCommands("Never skip `npm test`", ["npm test"]), []);
  assert.deepEqual(forbiddenCommands("Don't push without running `npm test`", ["npm test"]), []);
  assert.deepEqual(forbiddenCommands("Don't commit without running pytest", ["\\bpytest\\b"]), []);
  assert.deepEqual(forbiddenCommands("Never ship unless npm test passes", npm), []);
  assert.deepEqual(forbiddenCommands("Use pnpm, never npm", [...npm, ...pnpm]), npm);
  assert.deepEqual(derived("- Don't forget to run `pnpm lint`\n"), []);
  assert.deepEqual(derived("- Don't commit without running pytest\n"), []);
  assert.deepEqual(derived("- Never skip `npm test`\n"), []);
  assert.deepEqual(derived("- Don't touch anything outside src/\n"), []);
  assert.deepEqual(derived("- Don't change src/api/ without updating docs\n"), []);
  assert.deepEqual(derived("- Use pnpm, never npm\n"), [{ commands: ["(?<![\\w-])npm(?:[^\\w-]|$)"] }]);
});

test("S9.1 F1 a bare program word loses to a backticked form in the same clause", () => {
  assert.deepEqual(derived("- Never run `npm ci` in CI\n"), [{ commands: ["npm ci(?:[^\\w-]|$)"] }]);
});

test("S9.1 F5 docker-compose is not docker", () => {
  const [r] = mdRules(project("- Never use docker\n"), []);
  assert.ok(hits(r!, { tool: "Bash", command: "docker ps" }));
  assert.ok(!hits(r!, { tool: "Bash", command: "docker-compose up" }));
  assert.deepEqual(derived("- Avoid docker-compose up without --build\n"), []);
});

test("S9.1 F2 forget on a CLAUDE.md rule retires it for good", () => {
  const root = project("- Never use npm; use pnpm.\n");
  const [v] = mdRules(root, []);
  mutate(root, (rules) => ({ rules: [...rules, { ...v!, enforce: { mode: "block" } }], value: 0 }));
  const r = call("forget", { id: v!.id }, root);
  assert.match(r.text, /CLAUDE\.md/);
  assert.equal(load(root).rules.find((x) => x.id === v!.id)?.status, "retired");
  assert.equal(mdRules(root, load(root).rules).length, 0);
  // never stored: forget still hides it
  const root2 = project("- Never use npm; use pnpm.\n");
  const [v2] = mdRules(root2, []);
  assert.ok(!call("forget", { id: v2!.id }, root2).isError);
  assert.equal(mdRules(root2, load(root2).rules).length, 0);
});

test("S9.1 F3 a phrase that is not a correction counts nothing", () => {
  const r = rule({ id: "r_n", kind: "constraint", text: "Use pnpm, not npm", scope: { commands: ["(?<![\\w-])npm(?:[^\\w-]|$)"] } });
  const last = { ran: ["r_n"], broken: [] as string[] };
  for (const p of ["No problem, thanks", "No worries", "don't worry about it", "don't forget to add a test", "stop, let me think", "Try again", "do it again", "as I said in the README, it is fine", "I told you the build is slow"]) {
    assert.deepEqual(corrected(p, last, [r]), [], p);
  }
  assert.equal(corrected("I told you not to use npm", last, [r]).length, 1);
  assert.equal(corrected("no, stop using npm", last, [r]).length, 1);
  // overlap is always needed, even with one rule
  assert.deepEqual(corrected("I told you to use tabs", last, [r]), []);
});

test("S9.1 F3 an action that went through on a pass is not blamed", () => {
  const root = tempProject();
  const data = tmpDir("nsit-data-");
  const run = (event: string, payload: Record<string, unknown>) => runHook(event, { session_id: "p1", cwd: root, ...payload }, root, { CLAUDE_PLUGIN_DATA: data });
  mutate(root, (rules) => ({ rules: [...rules, rule({ id: "r_b", kind: "constraint", text: "Use pnpm, not npm", scope: { commands: ["(?<![\\w-])npm(?:[^\\w-]|$)"] }, enforce: { mode: "block" } })], value: 0 }));
  run("user-prompt-submit", { prompt: "go" });
  // S17: a denial first, then the approved allow_once (PreToolUse asks, PostToolUse with the same tool_use_id)
  run("pre-tool-use", { hook_event_name: "PreToolUse", tool_use_id: "d0", tool_name: "Bash", tool_input: { command: "npm install" } });
  const once = { tool_name: "mcp__plugin_never-say-it-twice_memory__allow_once", tool_input: { rule_id: "r_b", reason: "ok" }, tool_use_id: "a" };
  run("pre-tool-use", { hook_event_name: "PreToolUse", ...once });
  run("post-tool-use", { hook_event_name: "PostToolUse", ...once, tool_response: { content: [{ type: "text", text: "One pass for [r_b] x" }] } });
  const e = { tool_use_id: "n1", tool_name: "Bash", tool_input: { command: "npm install" } };
  const pre = run("pre-tool-use", { hook_event_name: "PreToolUse", ...e });
  assert.equal(pre.json?.hookSpecificOutput?.permissionDecision, undefined);
  run("post-tool-use", { hook_event_name: "PostToolUse", tool_response: { stdout: "ok" }, ...e });
  const o = run("user-prompt-submit", { prompt: "I told you not to use npm" });
  assert.equal(o.json?.systemMessage, undefined);
  assert.equal(violationCount(readStats(root)["r_b"]), 0);
});

test("S9.1 F6 habit phrases: folders with a trailing slash, 'next to'", () => {
  assert.ok(detect("Config files live in config/"));
  assert.ok(detect("Tests go in the __tests__ folder next to the component"));
});

test("S9.2 F8 md path rules need the verb to reach the path", () => {
  assert.deepEqual(derived("- Never write tests in src/, put them in test/\n"), []);
  assert.deepEqual(derived("- Don't edit files in `dist/`\n"), [{ paths: ["dist", "dist/**"] }]);
  assert.deepEqual(derived("- Never touch src/legacy/\n"), [{ paths: ["src/legacy", "src/legacy/**"] }]);
  assert.deepEqual(derived("- Do not modify anything under vendor/\n"), [{ paths: ["vendor", "vendor/**"] }]);
});

test("S9.3 G1 a dotted name or backtick span stays inside the forbid clause", () => {
  assert.deepEqual(forbiddenCommands("Never `./deploy.sh` by hand", ["\\./deploy\\.sh"]), ["\\./deploy\\.sh"]);
  assert.deepEqual(forbiddenCommands("Never run deploy.sh", ["deploy\\.sh"]), ["deploy\\.sh"]);
  assert.deepEqual(forbiddenCommands("Never touch yarn.lock with npm", ["\\bnpm\\b"]), ["\\bnpm\\b"]);
  assert.deepEqual(forbiddenCommands("Use pnpm. Never npm.", ["\\bpnpm\\b", "\\bnpm\\b"]), ["\\bnpm\\b"]);
  assert.deepEqual(derived("- Never run `./deploy.sh`\n"), [{ commands: ["\\./deploy\\.sh(?:[^\\w-]|$)"] }]);
});

/** A session against a CLAUDE.md "never use npm" rule: ask(prompt), then bash(cmd) runs the hooks and returns the violation count. */
function npmSession(extra: (root: string) => void = () => {}, md = "- Never use npm; use pnpm.\n") {
  const root = project(md);
  extra(root);
  const data = tmpDir("nsit-data-");
  const run = (event: string, payload: Record<string, unknown>) => runHook(event, { session_id: "g", cwd: root, ...payload }, root, { CLAUDE_PLUGIN_DATA: data });
  let n = 0;
  const count = () => Object.values(readStats(root)).reduce((t, s) => t + violationCount(s), 0);
  return {
    root,
    count,
    ask: (prompt: string, extra: Record<string, unknown> = {}) => run("user-prompt-submit", { prompt, ...extra }),
    bash: (command: string) => {
      const e = { tool_use_id: `t${n++}`, tool_name: "Bash", tool_input: { command } };
      const pre = run("pre-tool-use", { hook_event_name: "PreToolUse", ...e });
      run("post-tool-use", { hook_event_name: "PostToolUse", tool_response: { stdout: "ok" }, ...e });
      return pre;
    },
  };
}

test("S9.3 G2 undoing after a correction is not a new break", () => {
  const s = npmSession();
  s.ask("go");
  s.bash("npm install");
  assert.equal(s.count(), 1);
  s.ask("I told you not to use npm, undo that");
  s.bash("npm uninstall left-pad");
  assert.equal(s.count(), 1);
  s.ask("carry on");
  s.bash("npm install");
  assert.equal(s.count(), 2);
});

test("S9.3 G3 an action the prompt asks for is not a break", () => {
  const s = npmSession();
  s.ask("just run npm install");
  s.bash("npm install");
  assert.equal(s.count(), 0);
  s.ask("go on");
  s.bash("npm install");
  assert.equal(s.count(), 1);
});

test("S9.3 G3 asked(): commands and path prefixes, not a rule already blocking", async () => {
  const { asked } = await import("../src/hooks/prompt.ts");
  const cmd = rule({ id: "r_c", kind: "constraint", text: "Use pnpm, not npm", scope: { commands: ["(?<![\\w-])npm(?:[^\\w-]|$)"] } });
  const path = rule({ id: "r_p", kind: "constraint", text: "Never touch src/legacy/", scope: { paths: ["src/legacy", "src/legacy/**"] } });
  assert.deepEqual(asked("edit src/legacy/old.js please", [cmd, path]), ["r_p"]);
  assert.deepEqual(asked("run npm install", [cmd, path]), ["r_c"]);
  assert.deepEqual(asked("run npm install", [{ ...cmd, enforce: { mode: "block" } }]), []);
});

test("S9.3 G4 a call that used a pass is not told it broke the rule before", () => {
  const root = tempProject();
  const data = tmpDir("nsit-data-");
  const run = (event: string, payload: Record<string, unknown>) => runHook(event, { session_id: "p4", cwd: root, ...payload }, root, { CLAUDE_PLUGIN_DATA: data });
  mutate(root, (rules) => ({ rules: [...rules, rule({ id: "r_b", kind: "constraint", text: "Use pnpm, not npm", scope: { commands: ["(?<![\\w-])npm(?:[^\\w-]|$)"] }, enforce: { mode: "block" } })], value: 0 }));
  updateStats(root, (st) => {
    st["r_b"] = { surfaced: 0, violations: [{ at: "2026-01-01T00:00:00Z", session: "x", action: "npm i" }] };
  });
  run("user-prompt-submit", { prompt: "go" });
  // S17: a denial first, then the approved allow_once (PreToolUse asks, PostToolUse with the same tool_use_id)
  run("pre-tool-use", { hook_event_name: "PreToolUse", tool_use_id: "d0", tool_name: "Bash", tool_input: { command: "npm install" } });
  const once = { tool_name: "mcp__plugin_never-say-it-twice_memory__allow_once", tool_input: { rule_id: "r_b", reason: "ok" }, tool_use_id: "a" };
  run("pre-tool-use", { hook_event_name: "PreToolUse", ...once });
  run("post-tool-use", { hook_event_name: "PostToolUse", ...once, tool_response: { content: [{ type: "text", text: "One pass for [r_b] x" }] } });
  const pre = run("pre-tool-use", { hook_event_name: "PreToolUse", tool_use_id: "n1", tool_name: "Bash", tool_input: { command: "npm install" } });
  assert.equal(pre.json?.hookSpecificOutput?.permissionDecision, undefined);
  assert.ok(!JSON.stringify(pre.json ?? "").includes("broke this rule before"));
});

test("S9.4 H1 commands match after a path prefix or an interpreter", () => {
  const r = rule({ kind: "lesson", scope: { commands: ["deploy\\.sh"] } });
  const h = (command: string) => hits(r, { tool: "Bash", command });
  for (const c of ["./deploy.sh", "bash ./deploy.sh", "scripts/deploy.sh", "/usr/bin/deploy.sh now", "bash deploy.sh", "sudo node -x deploy.sh", "deploy.sh"]) assert.ok(h(c), c);
  for (const c of ["cat deploy.sh", "echo deploy.sh", "ls scripts"]) assert.ok(!h(c), c);
});

test("S9.4 H1 a path-prefixed script is blocked on the second break", () => {
  const s = npmSession(() => {}, "- Never run `deploy.sh`\n");
  s.ask("go");
  s.bash("./deploy.sh");
  s.ask("again");
  const msg = s.bash("bash scripts/deploy.sh");
  assert.equal(s.count(), 2);
  assert.match(JSON.stringify(msg.json) + JSON.stringify(readStats(s.root)), /deploy/);
});

test("S9.5 J1 an affirmation after a reminder is the user's say-so", () => {
  const s = npmSession();
  s.ask("go");
  s.bash("npm install");
  assert.equal(s.count(), 1);
  const f = join(s.root, "t.jsonl");
  writeFileSync(f, JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Go ahead anyway?" }] } }) + "\n");
  s.ask("yes, go ahead", { transcript_path: f });
  s.bash("npm install");
  assert.equal(s.count(), 1);
});

test("S9.5 J1 another prompt is no say-so", () => {
  const s = npmSession();
  s.ask("go");
  s.bash("npm install");
  s.ask("update the readme");
  s.bash("npm install");
  assert.equal(s.count(), 2);
});

test("S9.5 J1 a rule already blocking stays denied after yes", () => {
  const s = npmSession();
  s.ask("go");
  s.bash("npm install");
  s.ask("again");
  s.bash("npm install");
  s.ask("yes, go ahead");
  assert.equal(s.bash("npm install").json?.hookSpecificOutput?.permissionDecision, "deny");
});

test("S11 U8 hooks: yes after a question is not counted, yes after a statement is", () => {
  const dir = tmpDir("nsit-tr-");
  const say = (name: string, text: string) => {
    const f = join(dir, name);
    writeFileSync(f, JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text }] } }) + "\n");
    return { transcript_path: f };
  };
  for (const [text, counted] of [["Shall I go ahead anyway?", 1], ["Going ahead.", 2]] as const) {
    const s = npmSession();
    s.ask("go");
    s.bash("npm install");
    s.ask("yes, go ahead", say("t", text));
    s.bash("npm install");
    assert.equal(s.count(), counted, text);
  }
});
