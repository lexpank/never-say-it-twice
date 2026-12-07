import { test } from "node:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { mutate } from "../src/store/store.ts";
import { rule, tempProject } from "./helpers/project.ts";
import { runHook } from "./helpers/run.ts";
import { handle } from "../src/hooks/io.ts";

const payload = (cwd: string) => ({ session_id: "s1", cwd, hook_event_name: "SessionStart", source: "startup" });

test("no rules: one line saying memory is on and empty, exits 0, creates nothing", () => {
  const p = tempProject();
  const r = runHook("session-start", payload(p), p);
  assert.equal(r.code, 0);
  assert.match(r.json.hookSpecificOutput.additionalContext, /is on and empty.*memory__remember/);
  assert.equal(existsSync(join(p, ".claude")), false);
});

test("with rules: a briefing of the live ones", () => {
  const p = tempProject();
  mutate(p, (rules) => ({ rules: [...rules, rule({ text: "Rule A" }), rule({ text: "Rule B", status: "expired" }), rule({ text: "Rule C" })], value: null }));
  const r = runHook("session-start", payload(p), p);
  assert.equal(r.code, 0);
  assert.equal(r.json.hookSpecificOutput.hookEventName, "SessionStart");
  const c = r.json.hookSpecificOutput.additionalContext as string;
  assert.match(c, /Rule A/);
  assert.match(c, /Rule C/);
  assert.doesNotMatch(c, /Rule B/);
});

test("a broken rules.json: memory is paused and Claude is told", () => {
  const p = tempProject();
  mkdirSync(join(p, ".claude", "memory"), { recursive: true });
  writeFileSync(join(p, ".claude", "memory", "rules.json"), "<<<<<<< HEAD\n{}");
  const r = runHook("session-start", payload(p), p);
  assert.match(r.json.hookSpecificOutput.additionalContext, /memory is paused: rules\.json is not valid JSON/);
});

test("garbage on stdin: exits 0 quietly", () => {
  const p = tempProject();
  const r = runHook("session-start", "{not json", p);
  assert.equal(r.code, 0);
  assert.equal(r.stdout, "");
});

test("unknown hook name: exits 0 quietly", () => {
  const p = tempProject();
  const r = runHook("no-such-hook", payload(p), p);
  assert.equal(r.code, 0);
  assert.equal(r.stdout, "");
});

test("a handler that throws produces no output", async () => {
  const p = tempProject();
  const out = await handle(JSON.stringify(payload(p)), () => {
    throw new Error("boom");
  });
  assert.equal(out, "");
});

test("S20.1: more rules than the 500 checked per tool call: the briefing says how many are left out", () => {
  const p = tempProject();
  mutate(p, (rules) => ({ rules: [...rules, ...Array.from({ length: 503 }, (_, i) => rule({ id: `r_n${i}`, text: `Rule number ${i} keeps thing${i} apart`, scope: { paths: [`dir${i}/**`] } }))], value: null }));
  const c = runHook("session-start", payload(p), p).json.hookSpecificOutput.additionalContext as string;
  assert.match(c, /3 rules are over the 500 checked on each tool call/);
});
