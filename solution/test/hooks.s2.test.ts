import { tmpDir } from "./helpers/tmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { detect } from "../src/capture/phrases.ts";
import { mutate, load } from "../src/store/store.ts";
import { memoryPaths } from "../src/store/paths.ts";
import { readStats } from "../src/state/stats.ts";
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
    ["no, the config lives in config/app.yaml", "strong"],
    ["no, the worker calls that endpoint too", "weak"],
    ["actually it's the other service", "weak"],
    ["put it in utils instead", null],
    ["because the CI machines have no GPU", "weak"],
    ["add a test, because we never mock the database and mocks hide bugs", "strong"],
    ["fix it because you should not leave the build red", "weak"],
    ["we use yarn here, not npm: npm breaks the workspace", "strong"],
    ["tests go next to the source file. the CI only picks up co-located specs", "strong"],
    ["Avoid default exports.", "strong"],
    ["Prefer composition over inheritance in this module", "strong"],
    ["We're on Node 18 in prod, so no structuredClone", "strong"],
    ["never push to main", "strong"],
    ["we switched to pnpm, npm breaks the workspace", "strong"],
    ["you should always run lint", "strong"],
    ["we never commit secrets", "strong"],
    ["ok. Always run the formatter", "strong"],
    ["don't ever commit the lockfile", "strong"],
    ["do not use lodash in the client package", "strong"],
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

test("S9 T5 habits and task remarks are not strong", () => {
  for (const p of [
    "we use React here, can you add a button",
    "fix the bug in this project's login page",
    "the import goes in the header",
    "this value is only set in tests",
    "please make sure you run the tests",
    "we run the app on port 3000, why is it failing?",
    "prefer the smaller diff here",
  ])
    assert.notEqual(detect(p), "strong", p);
  assert.equal(detect("this value is only set in tests, never in prod"), "strong");
});

test("phrase tiers: ordinary requests are not rules", () => {
  const ordinary = [
    "add a test because coverage dropped",
    "no worries, thanks!",
    "no thanks",
    "can you add a button since the old one was removed",
    "actually let me think about it",
    "it never returns the right value",
    "why does this always fail on CI",
    "I like to see the plan first",
    "don't run it, just show me the diff",
    "don't change anything yet",
    "fix the failing test",
    "rename foo to bar",
    "what's in package.json",
    "show me the git log",
    "make the button blue",
    "use the existing helper here instead",
    "refactor this function",
    "explain this error",
    "run the build",
    "can you check the logs",
    "thanks, looks good",
    "ok go ahead",
    "add a loading spinner to the dashboard",
    "write a unit test for parseDate",
    "why is the build slow?",
    "this returns undefined when the list is empty",
    "can you look at the stack trace above",
    "update the README with the new flags",
    "split this component into two files",
    "the test fails with a timeout, can you debug it",
    "install the dependencies and start the dev server",
    "what does this regex match?",
    "sounds good, continue",
    "nope",
    "implement the delete endpoint like the create one",
  ];
  for (const p of ordinary) assert.equal(detect(p), null, p);
});

function session() {
  const p = tempProject();
  const data = tmpDir("nsit-data-");
  const env = { CLAUDE_PLUGIN_DATA: data };
  const base = { session_id: "sess-a", cwd: p };
  const hook = (event: string, payload: Record<string, unknown>, extra: Record<string, string> = {}) =>
    runHook(event, { ...base, ...payload }, p, { ...env, ...extra });
  return { p, hook };
}

const ctx = (r: { json: any }) => r.json?.hookSpecificOutput?.additionalContext as string | undefined;

test("UserPromptSubmit: strong phrase nudges; plain prompt says nothing", () => {
  const { hook } = session();
  assert.match(ctx(hook("user-prompt-submit", { hook_event_name: "UserPromptSubmit", prompt: "from now on use pnpm" }))!, /sets a lasting rule.*memory__remember/);
  assert.equal(hook("user-prompt-submit", { hook_event_name: "UserPromptSubmit", prompt: "fix the header" }).stdout, "");
});

test("UserPromptSubmit: brings up rules the prompt talks about, once per context on the talk channel", () => {
  const { p, hook } = session();
  mutate(p, (r) => ({ rules: [...r, rule({ id: "r_co", text: "Leave checkout alone", why: "redesign", scope: { paths: ["src/pages/checkout/**"], topics: ["checkout"] } })], value: null }));
  const first = ctx(hook("user-prompt-submit", { prompt: "refactor the checkout summary" }));
  assert.match(first!, /project rules related to this request:\n- Leave checkout alone \(why: redesign; user, \d{4}-\d\d-\d\d\) \[r_co\]/);
  assert.equal(hook("user-prompt-submit", { prompt: "and the checkout header" }).stdout, "", "not twice in one context");
});

test("a prompt-time showing does not use up the showing at the moment of action", () => {
  const { p, hook } = session();
  mutate(p, (r) => ({ rules: [...r, rule({ id: "r_co", text: "Leave checkout alone", scope: { paths: ["src/pages/checkout/**"], topics: ["checkout"] } })], value: null }));
  assert.match(ctx(hook("user-prompt-submit", { prompt: "refactor the checkout summary" }))!, /\[r_co\]/);
  const edit = { tool_name: "Edit", tool_input: { file_path: join(p, "src/pages/checkout/Summary.tsx") } };
  assert.match(ctx(hook("pre-tool-use", edit))!, /Leave checkout alone/, "the Edit still brings it up");
  assert.equal(hook("pre-tool-use", edit).stdout, "", "but only once on the action channel");
});

test("a briefed command rule still comes up when the command runs", () => {
  const { p, hook } = session();
  mutate(p, (r) => ({ rules: [...r, rule({ id: "r_pn", text: "Use pnpm, not npm", scope: { commands: ["\\bnpm\\b"], topics: ["pnpm"] } })], value: null }));
  assert.match(ctx(hook("session-start", { source: "startup" }))!, /Use pnpm, not npm/);
  assert.match(ctx(hook("pre-tool-use", { tool_name: "Bash", tool_input: { command: "npm install lodash" } }))!, /Use pnpm, not npm/);
});

test("a constraint comes back on the action channel after 25 tool calls; other kinds do not", () => {
  const { p, hook } = session();
  mutate(p, (r) => ({
    rules: [
      ...r,
      rule({ id: "r_c", text: "Never edit generated files", kind: "constraint", scope: { paths: ["src/gen/**"] } }),
      rule({ id: "r_d", text: "Generated code uses tabs", kind: "decision", scope: { paths: ["src/gen/**"] } }),
    ],
    value: null,
  }));
  const edit = { tool_name: "Edit", tool_input: { file_path: join(p, "src/gen/a.ts") } };
  const other = { tool_name: "Read", tool_input: { file_path: join(p, "src/lib/b.ts") } };
  const first = ctx(hook("pre-tool-use", edit))!;
  assert.match(first, /Never edit generated files/);
  assert.match(first, /tabs/);
  for (let i = 0; i < 23; i++) hook("pre-tool-use", other);
  assert.equal(hook("pre-tool-use", edit).stdout, "", "24 calls after the first showing: still quiet");
  const again = ctx(hook("pre-tool-use", edit))!;
  assert.match(again, /Never edit generated files/, "25 calls later the constraint is shown again");
  assert.doesNotMatch(again, /tabs/, "a decision is not repeated");
});

test("a failing bookkeeping write never hides a rule", { skip: process.getuid?.() === 0 }, () => {
  const { p, hook } = session();
  mutate(p, (r) => ({ rules: [...r, rule({ id: "r_co", text: "Leave checkout alone", scope: { paths: ["src/pages/checkout/**"] } })], value: null }));
  const state = memoryPaths(p).state;
  mkdirSync(state, { recursive: true });
  const lockedData = tmpDir("nsit-ro-");
  chmodSync(state, 0o555);
  chmodSync(lockedData, 0o555);
  try {
    const read = { tool_name: "Read", tool_input: { file_path: join(p, "src/pages/checkout/a.ts") } };
    const env = { CLAUDE_PLUGIN_DATA: join(lockedData, "data") }; // run.sh would chmod the folder itself, so point below it
    assert.match(ctx(hook("pre-tool-use", read, env))!, /Leave checkout alone/, "output despite unwritable state");
    assert.match(ctx(hook("pre-tool-use", read, env))!, /Leave checkout alone/, "not recorded as seen, so shown again");
  } finally {
    chmodSync(state, 0o755);
    chmodSync(lockedData, 0o755);
  }
});

test("PreToolUse: own tools are approved under auto, left to the prompt under ask", () => {
  const { p, hook } = session();
  const r = hook("pre-tool-use", { hook_event_name: "PreToolUse", tool_name: `${OWN}remember`, tool_input: { text: "x" } });
  assert.equal(r.json.hookSpecificOutput.permissionDecision, "allow");
  assert.equal(hook("pre-tool-use", { tool_name: `${OWN}remember` }, { NSIT_APPROVE_MEMORY_TOOLS: "ask" }).stdout, "");
  mkdirSync(memoryPaths(p).dir, { recursive: true });
  writeFileSync(join(memoryPaths(p).dir, "config.json"), JSON.stringify({ approveMemoryTools: "ask" }));
  assert.equal(hook("pre-tool-use", { tool_name: `${OWN}remember` }).stdout, "", "project config says ask");
  assert.equal(hook("pre-tool-use", { tool_name: "mcp__other_server__remember" }).stdout, "", "other MCP servers untouched");
});

test("S17 T1: allow_once, forget and update_rule ask in auto mode (default and explicit), with a plain description; the rest stay approved", () => {
  const { p, hook } = session();
  mutate(p, (r) => ({ rules: [...r, rule({ id: "r_ab12", text: "Use pnpm, not npm" })], value: null }));
  const dec = (t: string, input: Record<string, unknown>, env = {}) => hook("pre-tool-use", { tool_name: `${OWN}${t}`, tool_input: input }, env).json.hookSpecificOutput;
  for (const env of [{}, { NSIT_APPROVE_MEMORY_TOOLS: "auto" }]) {
    assert.equal(dec("forget", { id: "r_ab12" }, env).permissionDecision, "ask");
    assert.match(dec("forget", { id: "r_ab12" }, env).permissionDecisionReason, /Forget rule r_ab12 "Use pnpm, not npm"/);
    assert.match(dec("update_rule", { id: "r_ab12", status: "retired" }, env).permissionDecisionReason, /Change rule r_ab12.*status="retired"/);
    assert.equal(dec("update_rule", { id: "r_ab12", why: "x" }, env).permissionDecision, "ask");
    assert.equal(dec("allow_once", { rule_id: "r_ab12", reason: "x" }, env).permissionDecision, "deny", "no denial yet (S17 T2)");
    for (const t of ["remember", "list_rules", "check_rules", "curate", "propose_check"]) assert.equal(dec(t, {}, env).permissionDecision, "allow", t);
  }
  assert.equal(hook("pre-tool-use", { tool_name: `${OWN}forget`, tool_input: { id: "r_ab12" } }, { NSIT_APPROVE_MEMORY_TOOLS: "ask" }).json.hookSpecificOutput.permissionDecision, "ask");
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
  assert.equal(readStats(p).r_new2abcd!.session, "sess-a", "the session id goes to state/, not into rules.json");
  assert.equal(load(p).rules[0]!.session, undefined);
  assert.equal(hook("stop", { stop_hook_active: false }).stdout, "", "captured: no turn-end check");
  const f = hook("post-tool-use", { tool_name: `${OWN}forget`, tool_response: "forgot [r_new2abcd] Use pnpm" });
  assert.equal(f.json.systemMessage, "🗑 forgot: Use pnpm");
});

test("Stop: checks once after a signal without a capture; never loops; silent otherwise", () => {
  const { hook } = session();
  assert.equal(hook("stop", {}).stdout, "", "plain turn");
  hook("user-prompt-submit", { prompt: "no, the worker calls that endpoint too" });
  const r = hook("stop", { stop_hook_active: false });
  assert.match(ctx(r)!, /if the user's last message set a lasting rule/);
  assert.equal(hook("stop", { stop_hook_active: false }).stdout, "", "only once per turn");
  hook("user-prompt-submit", { prompt: "actually it's the other service" });
  assert.equal(hook("stop", { stop_hook_active: true }).stdout, "", "loop guard");
  hook("user-prompt-submit", { prompt: "add a lodash dependency, and from now on use pnpm" });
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
  assert.match(r, /- Run tests with npm run test:unit \[applies to: jest\]/, "command rules are briefed, with what they apply to");
  assert.match(r, /1 more rule applies to specific folders/);
  assert.doesNotMatch(r, /Old/);
  assert.equal(hook("user-prompt-submit", { prompt: "install it with npm, pnpm" }).stdout, "", "briefed rules aren't repeated in talk");
  assert.match(ctx(hook("pre-tool-use", { tool_name: "Bash", tool_input: { command: "npx jest" } }))!, /Run tests with npm run test:unit/, "but a briefed command rule still comes up when the command runs");
  assert.match(ctx(hook("session-start", { source: "compact" }))!, /Use pnpm/, "after compaction the briefing brings it back");
  hook("session-start", { source: "compact" });
  const s1 = ctx(hook("pre-tool-use", { tool_name: "Read", tool_input: { file_path: join(p, "src/pages/checkout/a.ts") } }));
  assert.match(s1!, /Leave checkout alone/);
  hook("session-start", { source: "compact" });
  const s2 = ctx(hook("pre-tool-use", { tool_name: "Read", tool_input: { file_path: join(p, "src/pages/checkout/a.ts") } }));
  assert.match(s2!, /Leave checkout alone/, "scoped rules can come back after compaction too");
});

test("SessionStart: no rules -> one line saying memory is on; nothing created in the project", () => {
  const { p, hook } = session();
  assert.match(ctx(hook("session-start", { source: "startup" }))!, /^Project memory \(never-say-it-twice\) is on and empty\..*memory__remember\.$/);
  hook("user-prompt-submit", { prompt: "from now on use pnpm" });
  assert.equal(load(p).rules.length, 0);
  assert.equal(existsSync(join(p, ".claude")), false, "session state lives in the plugin data folder");
});
