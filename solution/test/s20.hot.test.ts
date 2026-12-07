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

test("S20 a 1 MB command does not stall; a block still applies, and a truncated command never gets a pass", () => {
  const { data, pre } = setup();
  const big = "echo " + "x".repeat(1_000_000);
  let t = Date.now();
  const ok = pre({ tool_input: { command: big }, tool_use_id: "u1" }, "big");
  assert.ok(Date.now() - t < 3000, `took ${Date.now() - t} ms`);
  assert.equal(ok.code, 0);
  assert.notEqual(ok.json?.hookSpecificOutput?.permissionDecision, "deny");
  const blocked = "npm install; echo " + "y".repeat(1_000_000);
  t = Date.now();
  assert.equal(pre({ tool_input: { command: blocked }, tool_use_id: "u2" }, "big").json?.hookSpecificOutput?.permissionDecision, "deny");
  assert.ok(Date.now() - t < 3000);
  // a pass for the exact (squashed) text of the truncated prefix is still no pass for the whole command
  writeFileSync(sessionFile(data, "big"), JSON.stringify({ epoch: 0, grants: { r_pnpm: { fp: fingerprint({ tool: "Bash", command: blocked }), expires: Date.now() + 60_000, reason: "x" } } }));
  assert.equal(pre({ tool_input: { command: blocked }, tool_use_id: "u3" }, "big").json?.hookSpecificOutput?.permissionDecision, "deny");
  // the sample kept for failure pairing is bounded too
  assert.ok(readFileSync(sessionFile(data, "big"), "utf8").length < 100_000);
});
