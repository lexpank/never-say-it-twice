// S20: the PreToolUse hot path: parallel bursts, a held lock, and huge commands.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mutate } from "../src/store/store.ts";
import { fingerprint } from "../src/enforce/violations.ts";
import { rule, tempProject } from "./helpers/project.ts";
import { pluginEnv, runHook, RUN_SH } from "./helpers/run.ts";
import { readStats } from "../src/state/stats.ts";
import { memoryPaths } from "../src/store/paths.ts";
import { tmpDir } from "./helpers/tmp.ts";

const blockNpm = () => rule({ id: "r_pnpm", text: "Use pnpm, not npm", kind: "constraint", scope: { commands: ["\\bnpm\\b"] }, enforce: { mode: "block" } });
const setup = () => {
  const root = tempProject();
  const data = tmpDir("nsit-data-");
  mutate(root, (rules) => ({ rules: [...rules, blockNpm(), rule({ id: "r_note", text: "Keep ls output short", kind: "constraint", scope: { commands: ["^ls\\b"] } })], value: 0 }));
  const pre = (payload: Record<string, unknown>, sid = "s20") => runHook("pre-tool-use", { session_id: sid, cwd: root, hook_event_name: "PreToolUse", tool_name: "Bash", ...payload }, root, { CLAUDE_PLUGIN_DATA: data });
  return { root, data, pre };
};
const sessionFile = (data: string, sid: string) => join(data, "sessions", `${sid}.json`);

test("S20 16 parallel PreToolUse on one session: clean stderr, exit 0, every answer right, nearly every count kept", async () => {
  const { root, data } = setup();
  const env = pluginEnv(root, { CLAUDE_PLUGIN_DATA: data });
  const one = (i: number) => new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
    const c = spawn(RUN_SH, ["hook", "pre-tool-use"], { env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "";
    c.stdout.on("data", (d) => (out += d));
    c.stderr.on("data", (d) => (err += d));
    c.on("close", (code) => resolve({ code, out, err }));
    c.stdin.end(JSON.stringify({ session_id: "burst", cwd: root, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: i % 2 ? "npm install" : "ls -la" }, tool_use_id: `u${i}` }));
  });
  const res = await Promise.all(Array.from({ length: 16 }, (_, i) => one(i)));
  res.forEach((r, i) => {
    assert.equal(r.err, "", `child ${i} stderr`);
    assert.equal(r.code, 0);
    if (i % 2) assert.equal(JSON.parse(r.out).hookSpecificOutput.permissionDecision, "deny", `npm call ${i} is denied`);
  });
  const s = JSON.parse(readFileSync(sessionFile(data, "burst"), "utf8"));
  assert.ok(s.calls.main >= 12 && s.calls.main <= 16, `calls counted: ${s.calls.main} of 16 (a count may be dropped only when a lock wait runs out)`);
  assert.deepEqual(readdirSync(join(data, "sessions")).filter((n) => n.includes("lock") || n.endsWith(".tmp")), [], "no lock or temp file left");
});

test("S20 a session lock held past the budget: the deny is still returned, exit 0, well under 1.5 s", () => {
  const { data, pre } = setup();
  mkdirSync(join(data, "sessions"), { recursive: true });
  writeFileSync(`${sessionFile(data, "held")}.lock`, "held by a test\n"); // fresh: not stale for 10 s
  const t = Date.now();
  const r = pre({ tool_input: { command: "npm install" }, tool_use_id: "u1" }, "held");
  assert.ok(Date.now() - t < 1500, `took ${Date.now() - t} ms`);
  assert.equal(r.code, 0);
  assert.equal(r.json?.hookSpecificOutput?.permissionDecision, "deny");
  assert.equal(r.stderr, "");
});

test("S20 a pass is never granted when its consume cannot be written (lock held)", () => {
  const { data, pre } = setup();
  mkdirSync(join(data, "sessions"), { recursive: true });
  const cmd = "npm install";
  writeFileSync(sessionFile(data, "pass"), JSON.stringify({ epoch: 0, grants: { r_pnpm: { fp: fingerprint({ tool: "Bash", command: cmd }), expires: Date.now() + 60_000, reason: "user said so" } } }));
  const free = pre({ tool_input: { command: cmd }, tool_use_id: "u1" }, "pass");
  assert.notEqual(free.json?.hookSpecificOutput?.permissionDecision, "deny", "the grant is used once");
  assert.equal(JSON.parse(readFileSync(sessionFile(data, "pass"), "utf8")).grants.r_pnpm, undefined);
  writeFileSync(sessionFile(data, "pass"), JSON.stringify({ epoch: 0, grants: { r_pnpm: { fp: fingerprint({ tool: "Bash", command: cmd }), expires: Date.now() + 60_000, reason: "user said so" } } }));
  writeFileSync(`${sessionFile(data, "pass")}.lock`, "held by a test\n");
  const t = Date.now();
  const held = pre({ tool_input: { command: cmd }, tool_use_id: "u2" }, "pass");
  assert.ok(Date.now() - t < 1500);
  assert.equal(held.json?.hookSpecificOutput?.permissionDecision, "deny", "no consume, no pass");
  assert.ok(JSON.parse(readFileSync(sessionFile(data, "pass"), "utf8")).grants.r_pnpm, "the grant is still there");
});

test("S20.1 H1: a long command is checked whole by segments: a block behind 24 KB of small segments still denies, a clean one passes", () => {
  const { pre } = setup();
  const filler = "echo a; ".repeat(3000);
  const hit = pre({ tool_input: { command: `${filler}npm install` }, tool_use_id: "u1" }, "long");
  assert.equal(hit.json?.hookSpecificOutput?.permissionDecision, "deny");
  assert.match(hit.json?.hookSpecificOutput?.permissionDecisionReason, /Use pnpm/);
  const clean = pre({ tool_input: { command: `${filler}ls` }, tool_use_id: "u2" }, "long");
  assert.notEqual(clean.json?.hookSpecificOutput?.permissionDecision, "deny");
  assert.equal(clean.code, 0);
});

test("S20.1 H1: one 1 MB unquoted word cannot be checked: denied while a block rule is live, never passed, fast; quoted text is fine", () => {
  const { data, pre } = setup();
  const big = "echo " + "x".repeat(1_000_000);
  let t = Date.now();
  const r = pre({ tool_input: { command: big }, tool_use_id: "u1" }, "big");
  assert.ok(Date.now() - t < 3000, `took ${Date.now() - t} ms`);
  assert.equal(r.code, 0);
  assert.equal(r.json?.hookSpecificOutput?.permissionDecision, "deny");
  assert.match(r.json?.hookSpecificOutput?.permissionDecisionReason, /cannot be checked/);
  // a pass for the exact command is still no pass, and the denial is not offered to allow_once
  writeFileSync(sessionFile(data, "big"), JSON.stringify({ epoch: 0, grants: { r_pnpm: { fp: fingerprint({ tool: "Bash", command: big }), expires: Date.now() + 60_000, reason: "x" } } }));
  assert.equal(pre({ tool_input: { command: big }, tool_use_id: "u2" }, "big").json?.hookSpecificOutput?.permissionDecision, "deny");
  assert.deepEqual(JSON.parse(readFileSync(sessionFile(data, "big"), "utf8")).denials ?? {}, {});
  t = Date.now();
  const quoted = pre({ tool_input: { command: `echo "${"x".repeat(1_000_000)}"` }, tool_use_id: "u3" }, "big2");
  assert.ok(Date.now() - t < 3000);
  assert.notEqual(quoted.json?.hookSpecificOutput?.permissionDecision, "deny");
  assert.ok(readFileSync(sessionFile(data, "big"), "utf8").length < 100_000, "the sample kept for failure pairing is bounded");
});

test("S20.1 H3: a held curate-cache lock and failure-log lock cost the hook no wait (the cache is one try, the budget is shared)", () => {
  const { root, pre } = setup();
  writeFileSync(join(root, "CLAUDE.md"), "- Never run the nuke script.\n");
  const state = memoryPaths(root).state;
  mkdirSync(state, { recursive: true });
  for (const n of ["curate.json.lock", "failures.lock"]) writeFileSync(join(state, n), "held by a test\n");
  const t = Date.now();
  const r = pre({ tool_input: { command: "npm install" }, tool_use_id: "u1" }, "h3");
  assert.ok(Date.now() - t < 1000, `took ${Date.now() - t} ms`);
  assert.equal(r.code, 0);
  assert.equal(r.json?.hookSpecificOutput?.permissionDecision, "deny");
});

test("S20.1 H2: the realistic pattern \\bgit\\b.*\\bpush\\b.*--force on an 8 KB command stays well under 500 ms", () => {
  const { root, pre } = setup();
  mutate(root, (rules) => ({ rules: [...rules, rule({ id: "r_force", text: "Never force push", kind: "constraint", scope: { commands: ["\\bgit\\b.*\\bpush\\b.*--force"] }, enforce: { mode: "block" } })], value: 0 }));
  const segment = "git push x ".repeat(160); // 1.7 KB, no --force: the worst case for the backtracking form
  const t = Date.now();
  const r = pre({ tool_input: { command: Array(5).fill(segment).join("; ") }, tool_use_id: "u1" }, "h2");
  assert.ok(Date.now() - t < 500, `took ${Date.now() - t} ms`);
  assert.notEqual(r.json?.hookSpecificOutput?.permissionDecision, "deny");
  assert.equal(pre({ tool_input: { command: `${segment}--force` }, tool_use_id: "u2" }, "h2").json?.hookSpecificOutput?.permissionDecision, "deny");
});

test("S20.1 M2: a showing is counted even when its call never finishes (the PreToolUse tallies it, the next PostToolUse folds it into the stats)", () => {
  const { root, data, pre } = setup();
  mutate(root, (rules) => ({ rules: [...rules, rule({ id: "r_gen", text: "Generated files are never edited by hand", kind: "constraint", scope: { paths: ["src/gen/**"] } })], value: 0 }));
  const shown = pre({ tool_name: "Read", tool_input: { file_path: join(root, "src/gen/a.ts") }, tool_use_id: "u1" }, "m2");
  assert.match(shown.stdout, /Generated files/);
  assert.equal(readStats(root).r_gen?.surfaced ?? 0, 0, "not counted yet: PostToolUse never ran for u1");
  assert.equal(JSON.parse(readFileSync(sessionFile(data, "m2"), "utf8")).tally.r_gen, 1);
  runHook("post-tool-use", { session_id: "m2", cwd: root, hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: "ls" }, tool_response: { stdout: "" }, tool_use_id: "u2" }, root, { CLAUDE_PLUGIN_DATA: data });
  assert.equal(readStats(root).r_gen?.surfaced, 1);
  assert.equal(JSON.parse(readFileSync(sessionFile(data, "m2"), "utf8")).tally, undefined);
});

test("S20.1 M3: a deny whose first write finds the session locked retries once, so the denial is recorded for allow_once", () => {
  const { data, pre } = setup();
  mkdirSync(join(data, "sessions"), { recursive: true });
  const lock = `${sessionFile(data, "m3")}.lock`;
  writeFileSync(lock, "held by a test\n");
  spawn("sh", ["-c", `sleep 0.45; rm -f '${lock}'`], { stdio: "ignore", detached: true }).unref(); // longer than one 300 ms wait, shorter than two
  const r = pre({ tool_input: { command: "npm install" }, tool_use_id: "u1" }, "m3");
  assert.equal(r.json?.hookSpecificOutput?.permissionDecision, "deny");
  assert.ok(JSON.parse(readFileSync(sessionFile(data, "m3"), "utf8")).denials.r_pnpm, "the denial is recorded");
});

test("S20.1 L2: Glob in a folder shows its rules with one session write (shown, tally, reminded together) and no stats write", () => {
  const { root, data, pre } = setup();
  mutate(root, (rules) => ({ rules: [...rules, rule({ id: "r_gen", text: "Generated files are never edited by hand", kind: "constraint", scope: { paths: ["src/gen/**"] } })], value: 0 }));
  const r = pre({ tool_name: "Glob", tool_input: { pattern: "*.ts", path: join(root, "src/gen") }, tool_use_id: "u1" }, "l2");
  assert.match(r.stdout, /Generated files/);
  const s = JSON.parse(readFileSync(sessionFile(data, "l2"), "utf8"));
  assert.equal(s.tally.r_gen, 1);
  assert.ok(s.acted.main.r_gen);
  assert.deepEqual(readStats(root), {}, "stats are written by the PostToolUse that folds the tally");
});
