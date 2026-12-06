import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detect } from "../src/capture/phrases.ts";
import { mutate, load } from "../src/store/store.ts";
import { memoryPaths } from "../src/store/paths.ts";
import { rule, tempProject } from "./helpers/project.ts";
import { runHook } from "./helpers/run.ts";

const OWN = "mcp__plugin_never-say-it-twice_memory__";

test("phrase tiers", () => {
  const table: [string, "strong" | "weak" | null][] = [
    ["from now on use pnpm, not npm", "strong"],
    ["Going forward, write tests first", "strong"],
    ["In this repo we use tabs", "strong"],
    ["always run the linter before committing", "strong"],
    ["never push to main directly", "strong"],
    ["don't touch src/pages/checkout until the redesign PR is merged", "strong"],
    ["leave the API alone until it's released", "strong"],
    ["remember that staging uses a different database", "strong"],
    ["make sure to update the changelog", "strong"],
    ["we decided to drop IE support", "strong"],
    ["stop using moment.js", "strong"],
    ["I prefer small commits", "strong"],
    ["don't edit generated files", "strong"],
    ["use vitest instead of jest", "strong"],
    ["the payments module is off-limits", "strong"],
    ["no, the config lives in config/app.yaml", "weak"],
    ["actually it's the other service", "weak"],
    ["put it in utils instead", "weak"],
    ["because the CI machines have no GPU", "weak"],
    ["the reason is that the API is rate limited", "weak"],
    ["should we always use pnpm?", "weak"],
    ["why does this fail?", null],
    ["can you fix the header styles", null],
    ["add a button to the settings page", null],
    ["run the tests", null],
    ["what does this function do?", null],
  ];
  for (const [p, want] of table) assert.equal(detect(p), want, p);
});

function session() {
  const p = tempProject();
  const data = mkdtempSync(join(tmpdir(), "nsit-data-"));
  const env = { CLAUDE_PLUGIN_DATA: data };
  const base = { session_id: "sess-a", cwd: p };
  const hook = (event: string, payload: Record<string, unknown>, extra: Record<string, string> = {}) =>
    runHook(event, { ...base, ...payload }, p, { ...env, ...extra });
  return { p, hook };
}

const ctx = (r: { json: any }) => r.json?.hookSpecificOutput?.additionalContext as string | undefined;

test("UserPromptSubmit: strong phrase nudges; plain prompt says nothing", () => {
  const { hook } = session();
  assert.match(ctx(hook("user-prompt-submit", { hook_event_name: "UserPromptSubmit", prompt: "from now on use pnpm" }))!, /may state a lasting rule.*memory__remember/);
  assert.equal(hook("user-prompt-submit", { hook_event_name: "UserPromptSubmit", prompt: "fix the header" }).stdout, "");
});

test("UserPromptSubmit: brings up rules the prompt talks about, once per context", () => {
  const { p, hook } = session();
  mutate(p, (r) => ({ rules: [...r, rule({ id: "r_co", text: "Leave checkout alone", why: "redesign", scope: { paths: ["src/pages/checkout/**"], topics: ["checkout"] } })], value: null }));
  const first = ctx(hook("user-prompt-submit", { prompt: "refactor the checkout summary" }));
  assert.match(first!, /project rules related to this request:\n- Leave checkout alone \(why: redesign; user, \d{4}-\d\d-\d\d\) \[r_co\]/);
  assert.equal(hook("user-prompt-submit", { prompt: "and the checkout header" }).stdout, "", "not twice in one context");
});

test("PreToolUse: own tools are approved under auto, left to the prompt under ask", () => {
  const { p, hook } = session();
  const r = hook("pre-tool-use", { hook_event_name: "PreToolUse", tool_name: `${OWN}remember`, tool_input: { text: "x" } });
  assert.equal(r.json.hookSpecificOutput.permissionDecision, "allow");
  assert.equal(hook("pre-tool-use", { tool_name: `${OWN}remember` }, { NSIT_APPROVE_MEMORY_TOOLS: "ask" }).stdout, "");
  mkdirSync(memoryPaths(p).dir, { recursive: true });
  writeFileSync(join(memoryPaths(p).dir, "config.json"), JSON.stringify({ approveMemoryTools: "ask" }));
  assert.equal(hook("pre-tool-use", { tool_name: `${OWN}forget` }).stdout, "", "project config says ask");
  assert.equal(hook("pre-tool-use", { tool_name: "mcp__other_server__remember" }).stdout, "", "other MCP servers untouched");
});

test("PreToolUse: rules for the file or command, nothing elsewhere, no permission decision", () => {
  const { p, hook } = session();
  mutate(p, (r) => ({
    rules: [
      ...r,
      rule({ id: "r_co", text: "Leave checkout alone", scope: { paths: ["src/pages/checkout/**"] } }),
      rule({ id: "r_pn", text: "Use pnpm, not npm", scope: { commands: ["\\bnpm\\b"] } }),
    ],
    value: null,
  }));
  const read = hook("pre-tool-use", { tool_name: "Read", tool_input: { file_path: join(p, "src/pages/checkout/Summary.tsx") } });
  assert.match(ctx(read)!, /project rules for src\/pages\/checkout\/Summary\.tsx:\n- Leave checkout alone/);
  assert.equal(read.json.hookSpecificOutput.permissionDecision, undefined);
  assert.equal(hook("pre-tool-use", { tool_name: "Edit", tool_input: { file_path: join(p, "src/pages/checkout/Other.tsx") } }).stdout, "", "once per context");
  assert.equal(hook("pre-tool-use", { tool_name: "Edit", tool_input: { file_path: join(p, "src/lib/a.ts") } }).stdout, "");
  assert.equal(hook("pre-tool-use", { tool_name: "Read", tool_input: { file_path: "/etc/hosts" } }).stdout, "", "outside the project");
  assert.match(ctx(hook("pre-tool-use", { tool_name: "Bash", tool_input: { command: "npm install left-pad" } }))!, /Use pnpm, not npm/);
  const sub = hook("pre-tool-use", { agent_id: "agent-1", tool_name: "Read", tool_input: { file_path: join(p, "src/pages/checkout/Summary.tsx") } });
  assert.match(ctx(sub)!, /Leave checkout alone/, "a subagent has its own context");
});

test("PostToolUse: 📌 line for the user, session stamped, turn marked captured", () => {
  const { p, hook } = session();
  mutate(p, (r) => ({ rules: [...r, rule({ id: "r_new2abcd", text: "Use pnpm" })], value: null }));
  hook("user-prompt-submit", { prompt: "from now on use pnpm" });
  const r = hook("post-tool-use", {
    tool_name: `${OWN}remember`,
    tool_response: [{ type: "text", text: "remembered [r_new2abcd] Use pnpm · whole project\nNo reason recorded. If the user gives one, call update_rule with id r_new2abcd and why.\nTell the user in one short line what you remembered." }],
  });
  assert.equal(r.json.systemMessage, "📌 remembered: Use pnpm · whole project (no reason given; reply with one to add it)");
  assert.equal(load(p).rules[0]!.session, "sess-a");
  assert.equal(hook("stop", { stop_hook_active: false }).stdout, "", "captured: no turn-end check");
  const f = hook("post-tool-use", { tool_name: `${OWN}forget`, tool_response: "forgot [r_new2abcd] Use pnpm" });
  assert.equal(f.json.systemMessage, "🗑 forgot: Use pnpm");
});

test("Stop: checks once after a signal without a capture; never loops; silent otherwise", () => {
  const { hook } = session();
  assert.equal(hook("stop", {}).stdout, "", "plain turn");
  hook("user-prompt-submit", { prompt: "no, the config lives in config/app.yaml" });
  const r = hook("stop", { stop_hook_active: false });
  assert.match(ctx(r)!, /before finishing, check whether the user's last message \("no, the config lives in config\/app\.yaml"\)/);
  assert.equal(hook("stop", { stop_hook_active: false }).stdout, "", "only once per turn");
  hook("user-prompt-submit", { prompt: "actually it's the other service" });
  assert.equal(hook("stop", { stop_hook_active: true }).stdout, "", "loop guard");
  hook("user-prompt-submit", { prompt: "add a lodash dependency (don't run it)" });
  assert.equal(hook("stop", {}).stdout, "", "strong phrases were nudged at prompt time; not asked again");
});

test("SessionStart: briefing of project-wide rules, count of scoped ones; compact allows repeats", () => {
  const { p, hook } = session();
  mutate(p, (r) => ({
    rules: [
      ...r,
      rule({ id: "r_w1", text: "Use pnpm, not npm", why: "npm rewrites the lockfile", scope: { topics: ["pnpm", "npm"] } }),
      rule({ id: "r_s1", text: "Leave checkout alone", scope: { paths: ["src/pages/checkout/**"] } }),
      rule({ id: "r_c1", text: "Run tests with npm run test:unit", scope: { commands: ["\\bjest\\b"] } }),
      rule({ id: "r_old", text: "Old", status: "superseded" }),
    ],
    value: null,
  }));
  const r = ctx(hook("session-start", { hook_event_name: "SessionStart", source: "startup" }))!;
  assert.match(r, /Project memory \(never-say-it-twice\)/);
  assert.match(r, /Rules for this project:\n/);
  assert.match(r, /- Use pnpm, not npm \(why: npm rewrites the lockfile; user, /);
  assert.match(r, /- Run tests with npm run test:unit \[applies to commands matching \/\\bjest\\b\/\]/, "command rules are briefed, with what they apply to");
  assert.match(r, /1 more rule applies to specific folders/);
  assert.doesNotMatch(r, /Old/);
  assert.equal(hook("user-prompt-submit", { prompt: "install it with npm, pnpm" }).stdout, "", "briefed rules aren't repeated");
  assert.match(ctx(hook("session-start", { source: "compact" }))!, /Use pnpm/, "after compaction the briefing brings it back");
  hook("session-start", { source: "compact" });
  const s1 = ctx(hook("pre-tool-use", { tool_name: "Read", tool_input: { file_path: join(p, "src/pages/checkout/a.ts") } }));
  assert.match(s1!, /Leave checkout alone/);
  hook("session-start", { source: "compact" });
  const s2 = ctx(hook("pre-tool-use", { tool_name: "Read", tool_input: { file_path: join(p, "src/pages/checkout/a.ts") } }));
  assert.match(s2!, /Leave checkout alone/, "scoped rules can come back after compaction too");
});

test("SessionStart: no rules -> nothing; nothing created in the project", () => {
  const { p, hook } = session();
  assert.equal(hook("session-start", { source: "startup" }).stdout, "");
  hook("user-prompt-submit", { prompt: "from now on use pnpm" });
  assert.equal(load(p).rules.length, 0);
  assert.equal(existsSync(join(p, ".claude")), false, "session state lives in the plugin data folder");
});
