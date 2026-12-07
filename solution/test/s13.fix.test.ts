// S13.1: fixes for the S13 review findings (L1-L14).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { load, mutate } from "../src/store/store.ts";
import { decayProbation } from "../src/enforce/saves.ts";
import { readStats, updateStats } from "../src/state/stats.ts";
import { updateSession } from "../src/state/session.ts";
import { TOOLS, runTool } from "../src/mcp/tools.ts";
import { rule, tempProject } from "./helpers/project.ts";
import { session } from "./helpers/session.ts";
import { runHook } from "./helpers/run.ts";
import { spawnSync } from "node:child_process";
import { mdRules } from "../src/enforce/mdrules.ts";
import { tmpDir } from "./helpers/tmp.ts";

const call = (name: string, args: Record<string, unknown>, root: string) => ({ text: runTool(TOOLS.find((t) => t.name === name)!, args, root).content[0]!.text });
const add = (root: string, ...rs: ReturnType<typeof rule>[]) => mutate(root, (rules) => ({ rules: [...rules, ...rs], value: 0 }));

test("L1 probation decay: a fresh learned rule with no stats is not retired", () => {
  const root = tempProject();
  add(root, rule({ id: "r_new", text: "Fresh learned rule", who: "claude", probation: true }));
  assert.equal(decayProbation(root), 0);
  assert.equal(load(root).rules[0]!.status, "active");
});

test("L5 probation: a rule on probation with enforce block does not block; once confirmed it does", () => {
  const { root, turn, cmd } = session();
  add(root, rule({ id: "r_p", text: "Use pnpm, not npm", who: "claude", probation: true, scope: { commands: ["\\bnpm\\b"] }, enforce: { mode: "block" } }));
  turn();
  assert.equal(cmd("npm i").pre.json?.hookSpecificOutput?.permissionDecision, undefined);
  call("update_rule", { id: "r_p", confirm: true }, root);
  assert.equal(cmd("npm i").pre.json.hookSpecificOutput.permissionDecision, "deny");
});

test("L4 probation: reminded saves go to stats only: no 🛡 line, no way out of probation", () => {
  const { root, run, turn, act } = session();
  add(root, rule({ id: "r_g", text: "Never edit src/gen/", kind: "constraint", who: "claude", probation: true, scope: { paths: ["src/gen/**"] } }));
  mkdirSync(join(root, "src/gen"), { recursive: true });
  for (let i = 0; i < 3; i++) {
    turn();
    act("Read", { file_path: join(root, "src/gen/a.ts") });
    const next = run("user-prompt-submit", { prompt: "thanks" });
    assert.equal(next.json?.systemMessage, undefined, "no 🛡 for a plain Read");
    run("session-start", { source: "clear" }); // so the next Read is reminded again
  }
  assert.equal(readStats(root).r_g!.savesTotal, 3, "still recorded");
  assert.equal(load(root).rules[0]!.probation, true);
});

test("L2 cap: over the budget a rule with a forbidden form is still shown (so a break counts); plain reminders pause, with one note", () => {
  const { root, data, turn, cmd } = session();
  process.env.CLAUDE_PLUGIN_DATA = data; // the in-process write below goes where the hooks read
  add(root, rule({ id: "r_x", text: "Run lint before commit", scope: { commands: ["\\bgit commit\\b"] } }), rule({ id: "r_p", text: "Use pnpm, not npm", scope: { commands: ["\\bnpm\\b"] } }));
  turn();
  updateSession(root, "s1", (s) => void (s.injected.chars = 6000));
  const lint = cmd("git commit -m x").pre.json.hookSpecificOutput.additionalContext as string;
  assert.match(lint, /reminders are paused/);
  assert.doesNotMatch(lint, /Run lint/);
  assert.equal(cmd("git commit -m y").pre.json.hookSpecificOutput.additionalContext, "+1 more rule applies here (r_x): list_rules for the text.", "the note comes once; the held rule stays named");
  assert.match(cmd("npm i").pre.json.hookSpecificOutput.additionalContext, /Use pnpm/);
  turn();
  assert.match(cmd("npm i").post!.json.systemMessage, /⚠ broke a rule: Use pnpm/);
  delete process.env.CLAUDE_PLUGIN_DATA;
});

test("L6 per project: the dry run and the budget footer ignore sessions of other projects sharing the data folder", () => {
  const data = tmpDir("nsit-data-");
  process.env.CLAUDE_PLUGIN_DATA = data;
  const a = tempProject();
  const b = tempProject();
  const pre = (root: string, command: string) => runHook("pre-tool-use", { session_id: root === a ? "sa" : "sb", cwd: root, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } }, root, { CLAUDE_PLUGIN_DATA: data });
  add(a, rule({ id: "r_a", text: "Always write tests", scope: { commands: ["\\bjest\\b"] } }));
  add(b, rule({ id: "r_b", text: "Always write tests", scope: { commands: ["\\bjest\\b"] } }));
  runHook("user-prompt-submit", { session_id: "sb", cwd: b, prompt: "go" }, b, { CLAUDE_PLUGIN_DATA: data });
  pre(b, "npm i");
  pre(a, "ls"); // project A's session is the newest file in the shared folder
  assert.match(call("remember", { text: "Use pnpm, not npm", commands: ["\\bnpm\\b"] }, b).text, /would have matched: npm i/);
  assert.doesNotMatch(call("remember", { text: "Use pnpm, not npm", commands: ["\\bnpm\\b"] }, a).text, /would have matched/);
  runHook("pre-tool-use", { session_id: "sb", cwd: b, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "jest" } }, b, { CLAUDE_PLUGIN_DATA: data });
  assert.match(call("list_rules", { view: "score" }, b).text, /Context used: this session ~0\.\dK \(1 message added\)/);
  assert.doesNotMatch(call("list_rules", { view: "score" }, a).text, /Context used/);
  delete process.env.CLAUDE_PLUGIN_DATA;
});

const claudeMd = (root: string, ...lines: string[]) => writeFileSync(join(root, "CLAUDE.md"), lines.map((l) => `- ${l}\n`).join(""));
const proposeAll = (root: string, i = 0) => {
  const id = mdRules(root, [])[i]!.id;
  const text = call("propose_check", { rule_id: id }, root).text;
  return { text, plans: text.split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l)) };
};

test("L3 pre-push: never written over an existing hook, husky or a hooks folder that is already set", () => {
  const mk = () => {
    const root = tempProject();
    claudeMd(root, "Never push directly to main");
    return root;
  };
  const own = mk();
  mkdirSync(join(own, ".githooks"));
  writeFileSync(join(own, ".githooks/pre-push"), "#!/bin/sh\necho mine\n");
  const husky = mk();
  mkdirSync(join(husky, ".husky"));
  const path = mk();
  writeFileSync(join(path, ".git/config"), "[core]\n\thooksPath = .config/hooks\n");
  for (const root of [own, husky, path]) {
    const { text, plans } = proposeAll(root);
    assert.deepEqual(plans, [], "nothing to apply");
    assert.match(text, /already has its own git hooks/);
    assert.match(text, /by hand/);
    assert.match(text, /refs\/heads\/main/, "the lines to add are given");
    assert.doesNotMatch(text, /After it is applied/);
  }
});

test("L3 + L12 pre-push: one hook covers all push rules; no dead force-to-main line; an unknown commit is not called a force push", () => {
  const root = tempProject();
  claudeMd(root, "Never push directly to main", "Never force push to main", "Don't force push");
  const first = proposeAll(root, 0);
  const second = proposeAll(root, 1);
  assert.equal(first.plans.length, 1);
  assert.equal(first.plans[0].content, second.plans[0].content, "the same file for every push rule");
  const ids = mdRules(root, []).map((r) => r.id);
  for (const id of ids) assert.ok(first.plans[0].content.includes(id), `names ${id}`);
  assert.match(first.text, /set backed_by on each/);
  const hook = join(tmpDir("nsit-hook-"), "pre-push");
  writeFileSync(hook, first.plans[0].content);
  const repo = tmpDir("nsit-hookrepo-");
  spawnSync("git", ["-C", repo, "init", "-q"]);
  spawnSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "a"]);
  const head = spawnSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
  const push = (ref: string, remote: string) => spawnSync("sh", [hook], { cwd: repo, input: `refs/heads/x ${head} ${ref} ${remote}\n`, encoding: "utf8" }).status;
  assert.equal(push("refs/heads/feature", "1".repeat(40)), 0, "the remote's commit is not here: unknown, not a force push");
  assert.equal(push("refs/heads/main", "1".repeat(40)), 1, "main is refused anyway");
  // main + force-to-main only: the force line could never run
  const only = tempProject();
  claudeMd(only, "Never push directly to main", "Never force push to main");
  assert.doesNotMatch(proposeAll(only).plans[0].content, /merge-base/);
});

test("L9 preinstall: a package that is not private is not touched; the failure message has no stack trace", () => {
  const root = tempProject();
  claudeMd(root, "Use pnpm, never npm");
  const id = mdRules(root, [])[0]!.id;
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "lib", scripts: {} }));
  const out = call("propose_check", { rule_id: id }, root).text;
  assert.match(out, /not marked "private": true/);
  assert.equal(proposeAll(root).plans.length, 0);
  writeFileSync(join(root, "package.json"), JSON.stringify({ private: true, scripts: {} }));
  const [p] = proposeAll(root).plans;
  const script = JSON.parse(p.new_string.replace(/^.*"preinstall": /s, "").replace(/,$/, "")) as string;
  const bad = spawnSync("sh", ["-c", script], { env: { PATH: process.env.PATH, npm_config_user_agent: "npm/10" }, encoding: "utf8" });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /^Use pnpm in this project \(never-say-it-twice rule md_\w+\)\n$/);
});

test("L10 + L11 .gitignore: empty file gets a Write; .env* counts as ignored; a short exact edit; commit rules only; no negation", () => {
  const root = tempProject();
  claudeMd(root, "Never commit .env files");
  writeFileSync(join(root, ".gitignore"), "\n");
  const [empty] = proposeAll(root).plans;
  assert.equal(empty.old_string, undefined);
  assert.equal(empty.content, ".env\n.env.local\n.env.*.local\n");
  writeFileSync(join(root, ".gitignore"), "node_modules\n.env*\n");
  assert.match(proposeAll(root).text, /already ignores \.env/);
  writeFileSync(join(root, ".gitignore"), "node_modules\ndist\n");
  const [p] = proposeAll(root).plans;
  assert.equal(p.old_string, "dist");
  assert.doesNotMatch(p.new_string, /!|\.env\.\*\n|\.env\.\*$/);
  writeFileSync(join(root, ".gitignore"), "dist\nbuild\ndist\n"); // the last line is not unique: an Edit could not find it
  assert.equal(proposeAll(root).plans.length, 0);
  assert.match(proposeAll(root).text, /Add these lines to the end of \.gitignore/);
  const stored = tempProject();
  add(stored, rule({ id: "r_e", text: "Never edit .env", kind: "constraint", scope: { paths: [".env"] } }), rule({ id: "r_c", text: "Do not commit .env", kind: "constraint", scope: { paths: [".env"] } }));
  assert.match(call("propose_check", { rule_id: "r_e" }, stored).text, /^No ready-made check/, "editing is not what .gitignore stops");
  assert.match(call("propose_check", { rule_id: "r_c" }, stored).text, /create \.gitignore/);
});

test("L8 scorecard: a rule with no forbidden form is not told to retire for never scoring", () => {
  const root = tempProject();
  add(root, rule({ id: "r_f", text: "Always write tests", scope: { commands: ["\\bjest\\b"] } }), rule({ id: "r_n", text: "Never run jest", scope: { commands: ["\\bjest\\b"] } }));
  updateStats(root, (st) => void ((st.r_f = { surfaced: 12 }), (st.r_n = { surfaced: 12 })));
  const out = call("list_rules", { view: "score" }, root).text.split("\n");
  assert.doesNotMatch(out.find((l) => l.startsWith("r_f"))!, /retire/);
  assert.match(out.find((l) => l.startsWith("r_n"))!, /→ retire\?/);
});

const pushBlock = (root: string) => add(root, rule({ id: "r_pm", text: "Never push to main", kind: "constraint", scope: {}, enforce: { mode: "block", match: { commands: ["^git push .*\\bmain\\b"] } } }));

test("L13 wording and noise: the check offer comes once per session; /tidy names the rules a check fits; dry run says what it looked at", () => {
  const { root, turn, cmd } = session();
  pushBlock(root);
  turn();
  const first = cmd("git push origin main").pre.json.hookSpecificOutput.permissionDecisionReason as string;
  assert.match(first, /A check could enforce this outside Claude: propose_check rule_id r_pm/);
  const again = cmd("git push origin main").pre.json.hookSpecificOutput.permissionDecisionReason as string;
  assert.doesNotMatch(again, /propose_check/);
  assert.match(call("curate", {}, root).text, /Rules a check could enforce outside Claude[^\n]*: r_pm\./);
  assert.doesNotMatch(call("curate", {}, tempProject()).text, /check could enforce/);
});

test("L14 RULES.md: a project that has rules but no RULES.md gets it at session start", () => {
  const { root, run } = session();
  pushBlock(root);
  rmSync(join(root, ".claude/memory/RULES.md"));
  run("session-start", { source: "startup" });
  assert.match(readFileSync(join(root, ".claude/memory/RULES.md"), "utf8"), /Never push to main/);
});

test("M1: CLAUDE.md rules show in the scorecard, list_rules and the briefing before anything happened", () => {
  const root = tempProject();
  claudeMd(root, "Use pnpm, never npm");
  const id = mdRules(root, [])[0]!.id;
  assert.match(call("list_rules", { view: "score" }, root).text, new RegExp(`${id}  shown 0 · saves 0 · broken 0 .*Use pnpm, never npm`));
  assert.match(call("list_rules", {}, root).text, new RegExp(`\\[${id}\\] Use pnpm, never npm`));
  const r = runHook("session-start", { session_id: "m1", cwd: root, hook_event_name: "SessionStart", source: "startup" }, root);
  assert.match(r.json.hookSpecificOutput.additionalContext, /watches 1 rule from CLAUDE\.md/);
});
