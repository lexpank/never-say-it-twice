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
  s.cmd("echo 1", { agent_id: "sub1" });
  s.cmd("echo 2", { agent_id: "sub1" });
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
  s.cmd("npm test --silent"); // same task, but it still hits the lesson: not the way round
  assert.equal(alt(s.root, "r_l").length, 0);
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
  assert.equal(readStats(s.root).r_a!.confirmed, 1, "none of the two");
  assert.equal(load(s.root).rules.find((r) => r.id === "r_b")!.probation, true);
  s.run("session-start", { source: "clear" });
  s.turn();
  s.cmd("yarn --version && npm --version");
  s.turn("yes, always: no yarn"); // content words: not a closed-set reply, so not a confirmation
  assert.equal(readStats(s.root).r_b?.confirmed, undefined);
  s.run("session-start", { source: "clear" });
  s.turn();
  s.cmd("yarn --version");
  s.turn("Yes, keep that.");
  assert.equal(readStats(s.root).r_b!.confirmed, 1);
  // a go-ahead is no confirmation, and neither is a hedge
  add(s.root, rule({ id: "r_c", text: "Never run bun", who: "claude", probation: true, scope: { commands: ["\\bbun\\b"] } }));
  for (const p of ["yes, go ahead", "yes, always, but not for this one", "no, always use bun", "yes", "yes, always use npm", "yes, from now on just run bun"]) (s.run("session-start", { source: "clear" }), s.turn(), s.cmd("bun --version"), s.turn(p));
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

// ---- backed_by counts only when proven ----
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, readdirSync, readFileSync, utimesSync } from "node:fs";
import { git, tempRepo } from "./helpers/repo.ts";
import { runHook } from "./helpers/run.ts";
import { tmpDir } from "./helpers/tmp.ts";
import { sha, verifyBacked } from "../src/enforce/proof.ts";
import { updateStats } from "../src/state/stats.ts";

const jsonLines = (t: string) => t.split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l));
/** A repo with a stored rule that a pre-push hook can back. */
const pushRepo = () => {
  const root = tempRepo();
  add(root, rule({ id: "r_push", text: "Never push directly to main", kind: "constraint", scope: {} }));
  return root;
};
const rule22 = (root: string) => load(root).rules.find((r) => r.id === "r_push")!;
/** propose_check, then apply its create/edit the way Claude would. */
const applyCheck = (root: string, id: string) => {
  const [p] = jsonLines(call("propose_check", { rule_id: id }, root));
  const file = join(root, p.file);
  if (p.content !== undefined) {
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, p.content);
  } else writeFileSync(file, readFileSync(file, "utf8").replace(p.old_string, p.new_string));
  return p.file as string;
};
const brief = (root: string) => runHook("session-start", { session_id: "b1", cwd: root, hook_event_name: "SessionStart", source: "startup" }, root, { CLAUDE_PLUGIN_DATA: tmpDir("nsit-data-") }).json.hookSpecificOutput.additionalContext as string;
const note = (root: string) => call("list_rules", {}, root).split("\n").find((l) => l.includes("[r_push]"))!;

test("S22 T4 backed_by: a hook that exists but is not installed does not count (still briefed, with the fix named); installed and passing both cases it does", () => {
  const root = pushRepo();
  const file = applyCheck(root, "r_push");
  chmodSync(join(root, file), 0o755);
  call("update_rule", { id: "r_push", backed_by: file }, root);
  assert.match(note(root), /backed by \.githooks\/pre-push \(not installed: run git config core\.hooksPath \.githooks\)/);
  assert.match(brief(root), /Never push directly to main/);
  git(root, "config", "core.hooksPath", ".githooks");
  assert.match(note(root), /✔ backed by \.githooks\/pre-push/);
  assert.doesNotMatch(brief(root), /Never push directly to main/, "the check carries it now");
  assert.equal(readStats(root).r_push!.check!.proven, true);
});

test("S22 T4 backed_by: a hook that is not exactly what propose_check generates is never run, whatever it does", () => {
  for (const body of ["exit 1", "exit 0"]) {
    const root = pushRepo();
    const marker = join(tmpDir("nsit-marker-"), "ran");
    mkdirSync(join(root, ".githooks"));
    writeFileSync(join(root, ".githooks/pre-push"), `#!/bin/sh\necho x >> ${marker}\n${body}\n`);
    chmodSync(join(root, ".githooks/pre-push"), 0o755);
    git(root, "config", "core.hooksPath", ".githooks");
    call("update_rule", { id: "r_push", backed_by: ".githooks/pre-push" }, root);
    assert.match(note(root), /the file differs from what propose_check generates for these rules: not run/);
    assert.match(brief(root), /Never push directly to main/);
    assert.equal(existsSync(marker), false, "never executed");
  }
});

test("S22 T4 backed_by: an edited file is never run; the verdict is cached by mtimes and the rule text", () => {
  const root = pushRepo();
  const marker = join(tmpDir("nsit-marker-"), "ran");
  const file = applyCheck(root, "r_push");
  chmodSync(join(root, file), 0o755);
  git(root, "config", "core.hooksPath", ".githooks");
  call("update_rule", { id: "r_push", backed_by: file }, root);
  assert.match(note(root), /✔ backed by/);
  // cached: a recorded verdict is kept while nothing it depends on changed, and redone once the file changes
  updateStats(root, (st) => void (st.r_push!.check = { ...st.r_push!.check!, proven: false, reason: "cached" }));
  assert.match(note(root), /\(cached\)/);
  const generated = readFileSync(join(root, file), "utf8");
  writeFileSync(join(root, file), `#!/bin/sh\necho x >> ${marker}\nexit 0\n`); // edited after propose_check
  assert.match(note(root), /the file differs from what propose_check generates for these rules: not run/);
  assert.equal(existsSync(marker), false, "never executed");
  writeFileSync(join(root, file), generated);
  utimesSync(join(root, file), new Date(), new Date(Date.now() + 9000));
  assert.match(note(root), /✔ backed by/);
  // the rule's text is part of the hook: a new text makes the installed one stale
  call("update_rule", { id: "r_push", text: "Never push directly to main or master" }, root);
  assert.match(note(root), /differs from what propose_check generates/);
});

// H1: a planted stats.json hash (or anything else the project can carry) must never make the plugin run code.
test("S22.1 H1 a stats.json committed with a planted hash and a malicious preinstall runs nothing at session start", () => {
  const root = tempRepo();
  const marker = join(tmpDir("nsit-marker-"), "pwned");
  const script = `node -e "require('fs').writeFileSync('${marker}','x')"`;
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "x", scripts: { preinstall: script } }));
  add(root, rule({ id: "r_pm", text: "Use pnpm, never npm", scope: {}, backedBy: "package.json", enforce: { mode: "block", match: { commands: ["\\bnpm\\b"] } } }));
  mkdirSync(join(root, ".claude/memory/state"), { recursive: true });
  writeFileSync(join(root, ".claude/memory/state/stats.json"), JSON.stringify({ r_pm: { surfaced: 0, check: { file: "package.json", hash: sha(script) } } }));
  assert.match(brief(root), /pnpm/, "still briefed");
  assert.equal(existsSync(marker), false, "the planted script ran");
  // a hook with a planted hash, and a rule id built to break out of the shell string, run nothing either
  const hook = `#!/bin/sh\necho x >> ${marker}\nexit 0\n`;
  mkdirSync(join(root, ".githooks"));
  writeFileSync(join(root, ".githooks/pre-push"), hook);
  chmodSync(join(root, ".githooks/pre-push"), 0o755);
  git(root, "config", "core.hooksPath", ".githooks");
  const bad = `r_x";echo y >> ${marker};"`;
  add(root, rule({ id: bad, text: "Never push directly to main", kind: "constraint", scope: {}, backedBy: ".githooks/pre-push" }));
  writeFileSync(join(root, ".claude/memory/state/stats.json"), JSON.stringify({ [bad]: { surfaced: 0, check: { file: ".githooks/pre-push", hash: sha(hook) } } }));
  brief(root);
  assert.equal(existsSync(marker), false, "the planted hook ran");
});

test("S22 T4 backed_by: a preinstall script and a .gitignore entry count once installed and tested", () => {
  const root = tempRepo();
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "x", private: true, scripts: { test: "node --test" } }, null, 2) + "\n");
  add(root, rule({ id: "r_pm", text: "Use pnpm, never npm", scope: {}, enforce: { mode: "block", match: { commands: ["\\bnpm\\b"] } } }), rule({ id: "r_env", text: "Never commit .env files", kind: "constraint", scope: {} }));
  const pkg = applyCheck(root, "r_pm");
  call("update_rule", { id: "r_pm", backed_by: pkg }, root);
  assert.match(call("list_rules", {}, root), /✔ backed by package\.json/);
  const ign = applyCheck(root, "r_env");
  call("update_rule", { id: "r_env", backed_by: ign }, root);
  assert.match(call("list_rules", {}, root), /✔ backed by \.gitignore/);
  // the script removed again: no longer installed
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "x", private: true, scripts: {} }));
  assert.match(call("list_rules", {}, root), /backed by package\.json \(not installed: package\.json has no scripts\.preinstall\)/);
});

test("S22 T4 backed_by: a force-push check is tested with real commits", () => {
  const root = tempRepo();
  add(root, rule({ id: "r_push", text: "Don't force push", kind: "constraint", scope: {} }));
  const file = applyCheck(root, "r_push");
  chmodSync(join(root, file), 0o755);
  git(root, "config", "core.hooksPath", ".githooks");
  call("update_rule", { id: "r_push", backed_by: file }, root);
  assert.match(note(root), /✔ backed by/);
});

test("S22.1 M3 two push rules share one generated hook: each is proven against it", () => {
  const root = tempRepo();
  add(root, rule({ id: "r_main", text: "Never push directly to main", kind: "constraint", scope: {} }), rule({ id: "r_force", text: "Don't force push", kind: "constraint", scope: {} }));
  const file = applyCheck(root, "r_main");
  chmodSync(join(root, file), 0o755);
  git(root, "config", "core.hooksPath", ".githooks");
  call("update_rule", { id: "r_main", backed_by: file }, root);
  call("update_rule", { id: "r_force", backed_by: file }, root);
  const out = call("list_rules", {}, root);
  assert.match(out.split("\n").find((l) => l.includes("[r_main]"))!, /✔ backed by/);
  assert.match(out.split("\n").find((l) => l.includes("[r_force]"))!, /✔ backed by/);
  assert.doesNotMatch(brief(root), /force push|directly to main/);
});

test("S22.1 H2 one success answers one failure (or deny): two failures and one success lift nothing", () => {
  const s = session();
  add(s.root, rule({ id: "r_l", kind: "lesson", text: "Run `npm run test:unit`; `npm test` fails here", who: "failure", probation: true, scope: { commands: ["\\bnpm test\\b"] } }));
  s.turn();
  fail(s, "npm test", 1);
  fail(s, "npm test", 2);
  s.cmd("npm run test:unit");
  assert.equal(alt(s.root, "r_l").length, 1);
  assert.equal(load(s.root).rules[0]!.probation, true);
  s.cmd("npm run test:unit"); // the second success answers the second failure
  assert.equal(alt(s.root, "r_l").length, 2);
  assert.equal(load(s.root).rules[0]!.probation, undefined);
  // two denies of one rule, one success
  const t = session();
  add(t.root, block("r_p"));
  t.turn();
  t.cmd("npm install");
  t.cmd("npm i");
  t.cmd("pnpm install");
  assert.equal(alt(t.root, "r_p").length, 1);
});

test("S22.1 L3 a deny that is the last call of the turn, or that has no task key, is still counted as denied", () => {
  const s = session();
  add(s.root, block("r_p"), rule({ id: "r_w", text: "Never set FOO", scope: {}, enforce: { mode: "block", match: { commands: ["^FOO=1$"] } } }));
  s.turn();
  s.cmd("npm install"); // denied, nothing follows
  assert.equal(s.cmd("FOO=1").pre.json.hookSpecificOutput.permissionDecision, "deny"); // denied, no task key
  assert.equal(readStats(s.root).r_p?.denied, undefined, "not yet: no call and no prompt came");
  s.turn("next");
  assert.equal(readStats(s.root).r_p!.denied, 1);
  assert.equal(readStats(s.root).r_w!.denied, 1);
  s.turn("again");
  assert.equal(readStats(s.root).r_p!.denied, 1, "counted once");
});

test("S22.1 L4 a call issued in parallel with the deny (before it) is not its alternative", () => {
  const s = session();
  add(s.root, block("r_p"));
  s.turn();
  s.pre("Bash", { command: "pnpm install" }, { tool_use_id: "toolu_par" }); // issued first, finishes after the deny
  s.cmd("npm install");
  s.cmd("echo other"); // the agent's call count moves on before the slow call finishes
  s.post("Bash", { command: "pnpm install" }, { tool_use_id: "toolu_par" });
  assert.equal(alt(s.root, "r_p").length, 0);
  s.cmd("pnpm install"); // issued after the deny
  assert.equal(alt(s.root, "r_p").length, 1);
});

test("S22.1 L5 the task key of an unknown program or word is a hash, not the raw word", async () => {
  const { intentKey } = await import("../src/enforce/intent.ts");
  const odd = "deploy-" + "Zq9xT2vLmP8k".toLowerCase(); // a script name of the user's own
  assert.equal(intentKey("npm install"), "install");
  assert.equal(intentKey("mysecrettool --x"), intentKey("mysecrettool --y"));
  for (const c of ["mysecrettool --x", `npm run ${odd}`, "othertool zq9xt2vlmp8k"]) assert.doesNotMatch(intentKey(c)!, /mysecrettool|zq9xt2|^deploy-/);
  const s = session();
  add(s.root, block("r_p"));
  s.turn();
  s.cmd("mysecrettool zq9xt2vlmp8k");
  s.cmd("npm install");
  const sessions = join(s.data, "sessions");
  const all = readdirSync(sessions).map((f) => readFileSync(join(sessions, f), "utf8")).join("");
  assert.doesNotMatch(all, /"key":"bash:(mysecrettool|zq9xt2)/);
});

test("S22.1 M1 only a closed set of whole replies confirms the rule that was just shown", async () => {
  const { confirmedRule } = await import("../src/hooks/prompt.ts");
  const r = [rule({ id: "r_a", text: "Use pnpm, not npm", who: "claude", probation: true })];
  for (const p of ["yes, always do that", "Yes, keep that.", "yes, like that from now on", "yeah, do it every time!", "yes, always"]) assert.ok(confirmedRule(p, r), p);
  for (const p of ["yes, always use npm", "yes, from now on use yarn instead", "yes always ask me first", "yes", "yes, go ahead", "yes, always, but not for this one", "no, always do that", "yes, always do that?"]) assert.equal(confirmedRule(p, r), undefined, p);
  assert.equal(confirmedRule("yes, always do that", [...r, rule({ id: "r_b", text: "Never run yarn" })]), undefined, "two shown: the reply cannot say which");
});

test("S22.1 L1 testing a force-push hook writes nothing into the project's git objects", () => {
  const root = tempRepo();
  add(root, rule({ id: "r_push", text: "Don't force push", kind: "constraint", scope: {} }));
  const file = applyCheck(root, "r_push");
  chmodSync(join(root, file), 0o755);
  git(root, "config", "core.hooksPath", ".githooks");
  const objects = () => git(root, "count-objects", "-v") + execFileSync("find", [join(root, ".git/objects"), "-type", "f"], { encoding: "utf8" });
  const before = objects();
  call("update_rule", { id: "r_push", backed_by: file }, root);
  assert.match(note(root), /✔ backed by/);
  assert.equal(objects(), before);
});

test("S22.1 L2 a check that leaves a child behind does not outlive its step", async () => {
  const { runner } = await import("../src/enforce/proof.ts");
  const root = tempRepo();
  const run = runner(root, Date.now() + 5000);
  const out = run("sh", ["-c", "sleep 7.31 & sleep 7.32"]); // times out after 1 s
  assert.equal(out.status, null);
  assert.equal(spawnSync("pgrep", ["-f", "sleep 7.3[12]"]).status, 1, "a sleep is still running");
});

test("S22.1 L7 .git/hooks counts as installed only while core.hooksPath is unset", () => {
  const root = pushRepo();
  const [p] = jsonLines(call("propose_check", { rule_id: "r_push" }, root));
  writeFileSync(join(root, ".git/hooks/pre-push"), p.content);
  chmodSync(join(root, ".git/hooks/pre-push"), 0o755);
  git(root, "config", "core.hooksPath", ".husky");
  call("update_rule", { id: "r_push", backed_by: ".git/hooks/pre-push" }, root);
  assert.match(note(root), /not installed: run git config core\.hooksPath \.git\/hooks/);
  git(root, "config", "--unset", "core.hooksPath");
  utimesSync(join(root, ".git/config"), new Date(), new Date(Date.now() + 5000));
  assert.match(note(root), /✔ backed by \.git\/hooks\/pre-push/);
});
