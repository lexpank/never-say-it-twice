import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { load, mutate } from "../src/store/store.ts";
import { decayProbation } from "../src/enforce/saves.ts";
import { readStats, updateStats } from "../src/state/stats.ts";
import { readSession, updateSession } from "../src/state/session.ts";
import { TOOLS, runTool } from "../src/mcp/tools.ts";
import { tempProject } from "./helpers/project.ts";
import { rule } from "./helpers/project.ts";
import { mdRules } from "../src/enforce/mdrules.ts";
import { ruleProblem } from "../src/store/schema.ts";
import { tmpDir } from "./helpers/tmp.ts";
import { session } from "./helpers/session.ts";

const call = (name: string, args: Record<string, unknown>, root: string) => ({ text: runTool(TOOLS.find((t) => t.name === name)!, args, root).content[0]!.text });
const claudeMd = (root: string, ...lines: string[]) => writeFileSync(join(root, "CLAUDE.md"), lines.map((l) => `- ${l}\n`).join(""));
const evidence = (root: string, id: string) => readStats(root)[id]?.evidence ?? [];
const reminded = (root: string) => Object.entries(readStats(root)).filter(([, x]) => x.reminded);

test("S13 T1 evidence: the recommended form counts once per turn, as reminded only (no proof, no 🛡 line)", () => {
  const { root, turn, cmd } = session();
  claudeMd(root, "Use pnpm, never npm");
  turn();
  assert.equal(cmd("pnpm install").post!.json, null);
  assert.equal(cmd("pnpm test").post!.json, null, "once per turn");
  assert.equal(reminded(root).length, 1);
  assert.equal(reminded(root)[0]![1].reminded, 1);
  turn();
  cmd("pnpm test");
  assert.equal(reminded(root)[0]![1].reminded, 2);
  assert.equal(reminded(root)[0]![1].alternative, undefined);
});

test("S13 T1 evidence: not for the wrong program, a broken rule, or a rule the context has not seen", () => {
  const { root, turn, cmd } = session();
  claudeMd(root, "Use pnpm, never npm");
  turn();
  assert.equal(cmd("yarn install").post!.json, null);
  assert.equal(cmd("echo pnpm").post!.json, null);
  assert.equal(reminded(root).length, 0);
  // a stored rule is not seen until shown: a subagent never saw it
  const s = session();
  mutate(s.root, (rules) => ({ rules: [...rules, rule({ id: "r_p", text: "Use pnpm, not npm", scope: { commands: ["\\bnpm\\b"] } })], value: 0 }));
  s.turn();
  assert.equal(s.cmd("pnpm install", { agent_id: "sub1" }).post!.json, null);
  assert.equal(reminded(s.root).length, 0);
  assert.equal(s.cmd("pnpm install").post!.json, null, "not shown yet either (pnpm is not its trigger)");
});

test("S13 T1 evidence: a deny, then the same task done another way: one verified alternative, linked to the deny", () => {
  const { root, turn, cmd } = session();
  mutate(root, (rules) => ({ rules: [...rules, rule({ id: "r_p", text: "Use pnpm, not npm", scope: { commands: ["\\bnpm\\b"] }, enforce: { mode: "block" } })], value: 0 }));
  turn();
  const d = cmd("npm install");
  assert.equal(d.pre.json.hookSpecificOutput.permissionDecision, "deny");
  assert.equal(evidence(root, "r_p").length, 0);
  const ok = cmd("pnpm install");
  assert.match(ok.post!.json.systemMessage, /🛡 rule kept: Use pnpm, not npm \(took the allowed way/);
  assert.deepEqual(evidence(root, "r_p").map((x) => x.kind), ["alternative"]);
  assert.match(evidence(root, "r_p")[0]!.of!, /^d_/);
  assert.equal(readStats(root).r_p!.denied, 1);
  // denied again: no save
  turn();
  cmd("npm i");
  cmd("npm i");
  assert.equal(evidence(root, "r_p").length, 1);
});

test("S13 T1 evidence: reminded on a Read and no edit hit the rule: counted at the next prompt", () => {
  const { root, run, turn, act } = session();
  mutate(root, (rules) => ({ rules: [...rules, rule({ id: "r_g", text: "Never edit src/gen/", kind: "constraint", scope: { paths: ["src/gen/**"] } })], value: 0 }));
  mkdirSync(join(root, "src/gen"), { recursive: true });
  turn();
  const r = act("Read", { file_path: join(root, "src/gen/a.ts") });
  assert.match(r.pre.json.hookSpecificOutput.additionalContext, /Never edit src\/gen/);
  const next = run("user-prompt-submit", { prompt: "thanks, next" });
  assert.equal(next.json?.systemMessage, undefined, "a plain reminder is stats only: no 🛡 line");
  assert.equal(readStats(root).r_g!.reminded, 1);
  // an edit that hits the rule cancels it
  act("Read", { file_path: join(root, "src/gen/a.ts") });
  act("Edit", { file_path: join(root, "src/gen/a.ts"), old_string: "a", new_string: "b" });
  run("user-prompt-submit", { prompt: "ok" });
  assert.equal(readStats(root).r_g!.reminded, 1);
});

test("S13 T1 session start: one line on what the rules did since last time (breaks, and alternatives or confirmations)", () => {
  const { root, run, turn, cmd } = session();
  claudeMd(root, "Use pnpm, never npm");
  turn();
  cmd("npm i");
  cmd("npm i"); // a break, so there is something to tell
  const first = run("session-start", { source: "startup" });
  assert.match(first.json.systemMessage, /🛡 last session: 1 break \(details: \/rules score\)$/);
  assert.equal(run("session-start", { source: "startup" }).json?.systemMessage, undefined, "told once");
});

test("S13 T2 scorecard: worst first, hints, an md rule row, totals", () => {
  const { root, turn, cmd } = session();
  claudeMd(root, "Use pnpm, never npm");
  mutate(root, (rules) => ({
    rules: [...rules, rule({ id: "r_a", text: "Never run jest", scope: { commands: ["\\bjest\\b"] } }), rule({ id: "r_b", text: "Use make build", enforce: { mode: "block" }, scope: {} }), rule({ id: "r_old", text: "Old thing", scope: { paths: ["x/**"] }, when: "2026-01-01T00:00:00Z" })],
    value: 0,
  }));
  updateStats(root, (st) => {
    st.r_a = { surfaced: 12 };
    st.r_b = { surfaced: 4, alternative: 2, reminded: 1, violations: [{ at: "2026-12-01T00:00:00Z", session: "s", action: "x" }, { at: "2026-12-01T00:00:00Z", session: "s", action: "x" }] };
  });
  turn();
  cmd("pnpm install"); // reminded, for the md rule
  const out = call("list_rules", { view: "score" }, root).text.split("\n");
  assert.match(out[0]!, /^r_b {2}shown 4 · reminded 1 · denied 0 · alternative 2 · confirmed 0 · broken 2 · block · last not yet {2}Use make build$/);
  assert.match(out.find((l) => l.startsWith("r_a"))!, /shown 12 · reminded 0 · denied 0 · alternative 0 · confirmed 0 · broken 0 · remind .*→ retire\? shown 12×, no sign it helped, never broken: \/forget r_a$/);
  assert.match(out.find((l) => l.startsWith("md_"))!, /reminded 1 · denied 0 · alternative 0 · confirmed 0 · broken 0 .* Use pnpm, never npm \(CLAUDE\.md:1\)$/);
  assert.match(out.find((l) => l.startsWith("r_old"))!, /→ retire\? never shown in \d+ days: \/forget r_old$/);
  assert.match(out.at(-1)!, /^Totals: 16 shown, 2 reminded, 0 denied, 2 alternative, 0 confirmed, 2 breaks, 1 blocking$/);
  assert.equal(call("list_rules", { view: "score" }, tempProject()).text, "No rules to score yet.");
});

test("S13 T3 budget: injected chars are counted; over the cap ordinary reminders stop, blocks and broken rules stay; a compact resets", () => {
  const { root, data, run, turn, cmd, pre } = session();
  process.env.CLAUDE_PLUGIN_DATA = data; // the in-process reads below look where the hooks wrote
  mutate(root, (rules) => ({
    rules: [...rules, rule({ id: "r_x", text: "Run lint before commit", scope: { commands: ["\\bgit commit\\b"] } }), rule({ id: "r_p", text: "Use pnpm, not npm", scope: { commands: ["\\bnpm\\b"] }, enforce: { mode: "block" } })],
    value: 0,
  }));
  turn();
  const first = cmd("git commit -m x");
  assert.match(first.pre.json.hookSpecificOutput.additionalContext, /Run lint/);
  const used = readSession(root, "s1").injected;
  assert.equal(used.events, 1);
  assert.equal(used.chars, first.pre.json.hookSpecificOutput.additionalContext.length);
  assert.match(call("list_rules", { view: "score" }, root).text, /Context used: this session ~\d\.\dK \(1 message added\) · avg ~/);
  // fill the budget, then a rule not shown yet stays quiet
  updateSession(root, "s1", (s) => void (s.injected.chars = 6000));
  updateSession(root, "s1", (s) => void (s.surfaced = {}, s.acted = {}, s.delivered = {}));
  assert.match(pre("Bash", { command: "git commit -m y" }, { tool_use_id: "t9" }).json.hookSpecificOutput.additionalContext, /^never-say-it-twice: reminders are paused[^\n]*\n\+1 more rule applies here \(r_x\)/); // the note and the held rule's id, not its text
  // a block still denies
  assert.equal(cmd("npm i").pre.json.hookSpecificOutput.permissionDecision, "deny");
  // a compact starts a new context with an empty meter, and the briefing counts again
  run("session-start", { source: "compact" });
  const after = readSession(root, "s1").injected;
  assert.ok(after.chars > 0 && after.chars < 1000 && after.events === 1);
  delete process.env.CLAUDE_PLUGIN_DATA;
});

test("S13 T4 RULES.md: grouped, ordered, no counters, Ended capped, written on every store write", () => {
  const root = tempProject();
  const ended = Array.from({ length: 12 }, (_, i) => rule({ id: `r_e${String(i).padStart(2, "0")}`, text: `Old ${i}`, status: "retired", ended: { at: `2026-11-${String(i + 1).padStart(2, "0")}T00:00:00Z`, why: "retired with update_rule" } }));
  mutate(root, () => ({
    rules: [
      rule({ id: "r_b", text: "Use pnpm,\nnever npm", why: "npm breaks the workspace", when: "2026-12-06T10:00:00Z", scope: { commands: ["\\bnpm\\b"] } }),
      rule({ id: "r_a", text: "Keep it short", when: "2026-12-05T10:00:00Z" }),
      rule({ id: "r_c", text: "Don't edit until the redesign PR is merged.", when: "2026-12-06T09:00:00Z", scope: { paths: ["src/pages/checkout/**"] }, expires: { type: "until-merged", branch: "feature/checkout-redesign" } }),
      ...ended,
    ],
    value: 0,
  }));
  const md = readFileSync(join(root, ".claude/memory/RULES.md"), "utf8");
  assert.equal(
    md.split("\n").slice(0, 13).join("\n"),
    [
      "# Project rules (never-say-it-twice)",
      "<!-- generated from rules.json; edit with /remember, /forget, update_rule -->",
      "",
      "## Everywhere",
      "- Keep it short · user, 2026-12-05 · r_a",
      "",
      "## src/pages/checkout/**",
      "- Don't edit until the redesign PR is merged. · user, 2026-12-06 · until feature/checkout-redesign is merged · r_c",
      "",
      "## Commands: npm",
      "- Use pnpm, never npm — why: npm breaks the workspace · user, 2026-12-06 · r_b",
      "",
      "## Ended",
    ].join("\n"),
  );
  const lines = md.trimEnd().split("\n");
  const endedLines = lines.slice(lines.indexOf("## Ended") + 1);
  assert.equal(endedLines.length, 10);
  assert.equal(endedLines[0], "- ~~Old 11~~ — retired 2026-11-12 (retired with update_rule)");
  assert.doesNotMatch(md, /shown|reminded|alternative|broken/);
  // forget removes the line
  call("forget", { id: "r_a" }, root);
  assert.doesNotMatch(readFileSync(join(root, ".claude/memory/RULES.md"), "utf8"), /Keep it short/);
});

test("S13 T5 dry run: what the new rule would and would not match; the recommended tool; a quiet fresh session", () => {
  const { root, data, cmd, turn } = session();
  process.env.CLAUDE_PLUGIN_DATA = data;
  turn();
  for (const c of ["npm i", "npm ci", "npm i", "pnpm install", "ls", "git status"]) cmd(c);
  const r = call("remember", { text: "Use pnpm, not npm", commands: ["\\bnpm\\b"] }, root).text;
  assert.match(r, /\nwould have matched: npm i, npm ci \(recent commands\)\nwould not match: pnpm install\n/);
  assert.doesNotMatch(r, /⚠/);
  assert.match(call("update_rule", { id: /\[(r_\w+)\]/.exec(r)![1]!, commands: ["\\bnpm\\b"] }, root).text, /would have matched: npm i/);
  // a pattern that bans the recommended tool
  const bad = call("remember", { text: "Use pnpm for installs", commands: ["\\bpnpm\\b"], enforce: { match: { commands: ["\\bpnpm\\b"] } } }, root).text;
  assert.match(bad, /⚠ this rule would also block pnpm, which its text recommends\. Narrow it: update_rule id r_[a-z2-9]+/);
  // a rule that matches nothing, after enough commands
  const none = call("remember", { text: "Never run yarn", commands: ["\\byarn\\b"] }, root).text;
  assert.doesNotMatch(none, /⚠|matches no command/, "no noise for a pattern that has not matched yet");
  // a path rule gets no dry run
  assert.doesNotMatch(call("remember", { text: "Never edit src/gen/", paths: ["src/gen/**"] }, root).text, /would|⚠/);
  // a fresh session: silence
  const fresh = session();
  process.env.CLAUDE_PLUGIN_DATA = fresh.data;
  fresh.turn();
  fresh.cmd("ls");
  assert.doesNotMatch(call("remember", { text: "Never run yarn", commands: ["\\byarn\\b"] }, fresh.root).text, /⚠|would/);
  delete process.env.CLAUDE_PLUGIN_DATA;
});

test("S13 T6 probation: learned rules start on it, never block, and leave it by confirm or the lesson test (remember and status active never lift it)", () => {
  const { root, turn, cmd } = session();
  const learned = call("remember", { text: "Use pnpm, not npm", source: "claude", commands: ["\\bnpm\\b"] }, root).text;
  const id = /\[(r_\w+)\]/.exec(learned)![1]!;
  assert.match(learned, new RegExp(`On probation: .*update_rule id ${id} confirm true`));
  assert.equal(load(root).rules[0]!.probation, true);
  assert.equal(call("remember", { text: "Never run `rm -rf dist`", source: "failure" }, root).text.includes("On probation"), true);
  assert.equal(load(root).rules.find((r) => r.who === "failure")!.probation, true);
  assert.equal(call("remember", { text: "Always use tabs", commands: [] }, root).text.includes("probation"), false);
  assert.match(call("list_rules", {}, root).text, /🌱 learned, unconfirmed/);
  assert.match(call("list_rules", { view: "score" }, root).text, new RegExp(`→ confirm\\? learned, not confirmed: update_rule id ${id} confirm true`));
  // breaks are counted, never escalated
  turn();
  assert.match(cmd("npm i").pre.json.hookSpecificOutput.additionalContext, /\(.*learned.*\)/);
  for (let i = 0; i < 3; i++) {
    turn();
    const a = cmd("npm i");
    assert.match(a.post!.json.systemMessage, /⚠ broke a rule: Use pnpm, not npm \(\d×; on probation: not blocking\)/);
  }
  assert.notEqual(load(root).rules.find((r) => r.id === id)!.enforce?.mode, "block"); // S16: enforce now holds the derived form, in remind
  assert.equal(cmd("npm i").pre.json?.hookSpecificOutput?.permissionDecision, undefined);
  // confirm, status active, a user saying it again
  call("update_rule", { id, confirm: true }, root);
  assert.equal(load(root).rules.find((r) => r.id === id)!.probation, undefined);
  const again = call("remember", { text: "Never run `rm -rf dist`", source: "claude" }, root).text;
  assert.match(again, /already remembered/);
  const saidAgain = call("remember", { text: "never run rm -rf dist" }, root).text; // auto-approved: no say-so
  assert.equal(load(root).rules.find((r) => r.who === "failure")!.probation, true);
  assert.match(saidAgain, /On probation: .*update_rule id r_\w+ confirm true/);
  const failId = load(root).rules.find((r) => r.who === "failure")!.id;
  call("update_rule", { id: failId, status: "active" }, root);
  assert.equal(load(root).rules.find((r) => r.id === failId)!.probation, true, "status active is not a confirmation");
  call("update_rule", { id: failId, confirm: true }, root);
  assert.equal(load(root).rules.find((r) => r.id === failId)!.probation, undefined);
});

test("S13 T6 probation: a learned rule that never came up for 30 days is retired; user rules and busy ones stay", () => {
  const root = tempProject();
  const old = "2026-01-01T00:00:00Z";
  mutate(root, (rules) => ({
    rules: [...rules, rule({ id: "r_u", text: "User rule", when: old }), rule({ id: "r_l", text: "Quiet learned rule", who: "claude", probation: true, when: old }), rule({ id: "r_b", text: "Busy learned rule", who: "failure", probation: true, when: old })],
    value: 0,
  }));
  updateStats(root, (st) => void (st.r_b = { surfaced: 3, lastSurfaced: "2026-12-01T00:00:00Z" }));
  assert.equal(decayProbation(root, Date.parse("2026-12-06T00:00:00Z")), 1);
  const [b, l, u] = ["r_b", "r_l", "r_u"].map((id) => load(root).rules.find((r) => r.id === id)!);
  assert.equal(l!.status, "retired");
  assert.equal(l!.ended!.why, "never came up while on probation");
  assert.equal(b!.status, "active");
  assert.equal(u!.status, "active");
  assert.equal(decayProbation(root, Date.parse("2026-12-06T00:00:00Z")), 0);
});

const propose = (root: string, id: string) => call("propose_check", { rule_id: id }, root).text;
const jsonLines = (t: string) => t.split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l));
const pnpm = (root: string) => {
  claudeMd(root, "Use pnpm, never npm");
  return mdRules(root, [])[0]!.id;
};

test("S13 T7 propose_check: a preinstall script that works, no package.json explains, an existing preinstall is left alone", () => {
  const root = tempProject();
  const id = pnpm(root);
  assert.match(propose(root, id), /no package\.json/);
  const pkg = JSON.stringify({ name: "x", private: true, scripts: { test: "node --test" } }, null, 2) + "\n";
  writeFileSync(join(root, "package.json"), pkg);
  const out = propose(root, id);
  const [p] = jsonLines(out);
  assert.equal(p.file, "package.json");
  assert.match(out, new RegExp(`After it is applied: update_rule id ${id} backed_by "package.json"`));
  const edited = pkg.replace(p.old_string, p.new_string);
  const script = JSON.parse(edited).scripts.preinstall as string;
  assert.equal(JSON.parse(edited).scripts.test, "node --test");
  const run = (agent: string) => spawnSync("sh", ["-c", script], { env: { PATH: process.env.PATH, npm_config_user_agent: agent }, encoding: "utf8" });
  assert.equal(run("pnpm/9.0.0 npm/? node/v22").status, 0);
  const bad = run("npm/10.0.0 node/v22");
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, new RegExp(`Use pnpm in this project \\(never-say-it-twice rule ${id}\\)`));
  writeFileSync(join(root, "package.json"), JSON.stringify({ private: true, scripts: { preinstall: "echo hi" } }));
  assert.match(propose(root, id), /already has a preinstall script/);
  assert.deepEqual(jsonLines(propose(root, id)), []);
  const empty = '{"private":true,"scripts":{}}';
  writeFileSync(join(root, "package.json"), empty);
  assert.doesNotThrow(() => JSON.parse(empty.replace(jsonLines(propose(root, id))[0].old_string, jsonLines(propose(root, id))[0].new_string)));
});

test("S13 T7 propose_check: the pre-push hook refuses main and force pushes, and nothing else", () => {
  const hook = (line: string) => {
    const root = tempProject();
    claudeMd(root, line);
    const id = mdRules(root, [])[0]!.id;
    const out = propose(root, id);
    const [p] = jsonLines(out);
    assert.equal(p.file, ".githooks/pre-push");
    assert.match(out, /chmod \+x \.githooks\/pre-push && git config core\.hooksPath \.githooks/);
    const file = join(tmpDir("nsit-hook-"), "pre-push");
    writeFileSync(file, p.content);
    return (ref: string, ancestor: boolean) => {
      // a repo where "old" is an ancestor of "new" (or not)
      const repo = tmpDir("nsit-hookrepo-");
      const g = (...a: string[]) => spawnSync("git", ["-C", repo, ...a], { encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).stdout.trim();
      g("init", "-q", "-b", "main");
      g("commit", "-q", "--allow-empty", "-m", "a");
      const a = g("rev-parse", "HEAD");
      g("commit", "-q", "--allow-empty", "-m", "b");
      const b = g("rev-parse", "HEAD");
      g("checkout", "-q", "-b", "other", a);
      g("commit", "-q", "--allow-empty", "-m", "c");
      const c = g("rev-parse", "HEAD");
      return spawnSync("sh", [file], { cwd: repo, input: `refs/heads/x ${ancestor ? b : c} ${ref} ${ancestor ? a : b}\n`, encoding: "utf8" }).status === 0;
    };
  };
  const toMain = hook("Never push directly to main");
  assert.equal(toMain("refs/heads/main", true), false);
  assert.equal(toMain("refs/heads/feature", true), true);
  const forceAny = hook("Don't force push");
  assert.equal(forceAny("refs/heads/feature", false), false);
  assert.equal(forceAny("refs/heads/feature", true), true);
  const forceMain = hook("Never force push to main");
  assert.equal(forceMain("refs/heads/main", false), false);
  assert.equal(forceMain("refs/heads/main", true), true);
  assert.equal(forceMain("refs/heads/feature", false), true);
});

test("S13 T7 propose_check: .env goes into .gitignore; other rules get no check", () => {
  const root = tempProject();
  claudeMd(root, "Never commit .env files");
  const id = mdRules(root, [])[0]!.id;
  assert.deepEqual(jsonLines(propose(root, id)).map((p) => p.content), [".env\n.env.local\n.env.*.local\n"]);
  writeFileSync(join(root, ".gitignore"), "node_modules\ndist\n");
  const [p] = jsonLines(propose(root, id));
  assert.equal(p.old_string, "dist");
  assert.equal(p.new_string, "dist\n.env\n.env.local\n.env.*.local");
  writeFileSync(join(root, ".gitignore"), "node_modules\n.env\n");
  assert.match(propose(root, id), /already ignores \.env/);
  const other = tempProject();
  claudeMd(other, "Never run migrations against prod");
  assert.match(propose(other, "md_none"), /No rule with id/);
  mutate(other, (rules) => ({ rules: [...rules, rule({ id: "r_n", text: "Never edit src/gen/", scope: { paths: ["src/gen/**"] } })], value: 0 }));
  assert.match(propose(other, "r_n"), /^No ready-made check fits \[r_n\]/);
});

test("S13 T7 backed_by: the file must exist; a backed rule whose check is not proven is still briefed and enforced, and says why", () => {
  const { root, run, turn, cmd } = session();
  mutate(root, (rules) => ({ rules: [...rules, rule({ id: "r_pm", text: "Use pnpm, never npm", scope: { commands: ["\\bnpm\\b"] }, enforce: { mode: "block" } })], value: 0 }));
  writeFileSync(join(root, "package.json"), JSON.stringify({ private: true, scripts: {} }, null, 2));
  updateStats(root, (st) => void (st.r_pm = { surfaced: 3, violations: [{ at: "2026-12-01T00:00:00Z", session: "s", action: "x" }, { at: "2026-12-01T00:00:00Z", session: "s", action: "y" }] }));
  assert.match(call("list_rules", { view: "score" }, root).text, /→ check it\? broken 2×: propose_check rule_id r_pm/);
  assert.match(call("update_rule", { id: "r_pm", backed_by: ".githooks/x" }, root).text, /does not exist yet/);
  call("update_rule", { id: "r_pm", backed_by: "package.json" }, root);
  assert.equal(load(root).rules[0]!.backedBy, "package.json");
  const score = call("list_rules", { view: "score" }, root).text;
  assert.match(score, /Use pnpm, never npm backed by package\.json \(not installed: package.json has no scripts.preinstall/); // S22: only a proven check counts
  assert.doesNotMatch(score, /check it\?/);
  assert.match(run("session-start", { source: "startup" }).json.hookSpecificOutput.additionalContext, /Use pnpm/, "not proven: still briefed");
  turn();
  assert.equal(cmd("npm i").pre.json.hookSpecificOutput.permissionDecision, "deny");
  assert.equal(ruleProblem({ ...load(root).rules[0], backedBy: 3 }), "bad backedBy");
});

const npmRule = (root: string, over: Partial<Parameters<typeof rule>[0]> = {}) =>
  mutate(root, (rules) => ({ rules: [...rules, rule({ id: "r_pm", text: "Use pnpm, not npm", scope: { commands: ["\\bnpm\\b"] }, ...over })], value: 0 }));

test("S13 T8 subagents: each has its own reminders; a break counts once that agent has seen the rule", () => {
  const { root, turn, cmd } = session();
  npmRule(root);
  turn();
  assert.match(cmd("npm i").pre.json.hookSpecificOutput.additionalContext, /Use pnpm/); // the main agent is told
  assert.equal(cmd("npm i", { agent_id: "sub1" }).pre.json?.hookSpecificOutput?.additionalContext?.includes("Use pnpm"), true, "the subagent is told at its first matching call");
  turn();
  assert.equal(cmd("npm i", { agent_id: "sub1" }).post!.json.systemMessage.startsWith("⚠ broke a rule"), true, "a break by a subagent that was told counts");
  assert.equal(cmd("npm i", { agent_id: "sub2" }).post!.json, null, "a subagent that was never told is not blamed");
});

test("S13 T8 subagents and passes: a block denies in a subagent; allow_once from the main agent is used by whoever acts next", () => {
  const { root, turn, cmd, act } = session();
  npmRule(root, { enforce: { mode: "block" } });
  turn();
  assert.equal(cmd("npm i", { agent_id: "sub1" }).pre.json.hookSpecificOutput.permissionDecision, "deny");
  act("mcp__plugin_never-say-it-twice_memory__allow_once", { rule_id: "r_pm", reason: "the user said so" }, { tool_response: { content: [{ type: "text", text: "One pass for [r_pm] Use pnpm, not npm: go" }] } });
  const used = cmd("npm i", { agent_id: "sub1" }); // the pass is session-wide (documented)
  assert.equal(used.pre.json?.hookSpecificOutput?.permissionDecision, undefined);
  assert.equal(cmd("npm i").pre.json.hookSpecificOutput.permissionDecision, "deny", "one pass, one action");
});

test("S13 T8 compaction: the briefing comes back and rules shown before are shown again", () => {
  const { root, run, turn, act } = session();
  npmRule(root);
  mutate(root, (rules) => ({ rules: [...rules, rule({ id: "r_g", text: "Never edit src/gen/", kind: "constraint", scope: { paths: ["src/gen/**"] } })], value: 0 }));
  const read = () => act("Read", { file_path: join(root, "src/gen/a.ts") }).pre.json;
  assert.match(run("session-start", { source: "startup" }).json.hookSpecificOutput.additionalContext, /Use pnpm/);
  turn();
  assert.match(read().hookSpecificOutput.additionalContext, /Never edit src\/gen/);
  assert.equal(read(), null, "shown once per context");
  for (const source of ["compact", "clear"]) {
    assert.match(run("session-start", { source }).json.hookSpecificOutput.additionalContext, /Use pnpm/, `${source}: the briefing`);
    assert.match(read().hookSpecificOutput.additionalContext, /Never edit src\/gen/, `${source}: shown again at the next matching call`);
  }
});

test("S13 T7 backed_by works on a rule that is only a CLAUDE.md line: it becomes a stored rule", () => {
  const root = tempProject();
  const id = pnpm(root);
  writeFileSync(join(root, "package.json"), "{}");
  assert.match(call("update_rule", { id, backed_by: "package.json" }, root).text, /^updated \[md_/);
  assert.equal(load(root).rules[0]!.backedBy, "package.json");
  assert.equal(mdRules(root, load(root).rules).length, 0, "not derived twice");
});
