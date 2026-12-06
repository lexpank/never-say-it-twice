import { test } from "node:test";
import assert from "node:assert/strict";
import { mutate } from "../src/store/store.ts";
import { rule, tempProject } from "./helpers/project.ts";
import { runHook } from "./helpers/run.ts";
import { handle } from "../src/hooks/io.ts";

const payload = (cwd: string) => ({ session_id: "s1", cwd, hook_event_name: "SessionStart", source: "startup" });

test("no rules: prints nothing, exits 0", () => {
  const p = tempProject();
  const r = runHook("session-start", payload(p), p);
  assert.equal(r.code, 0);
  assert.equal(r.stdout, "");
});

test("with rules: one line of additionalContext", () => {
  const p = tempProject();
  mutate(p, (rules) => ({ rules: [...rules, rule(), rule({ status: "expired" }), rule()], value: null }));
  const r = runHook("session-start", payload(p), p);
  assert.equal(r.code, 0);
  assert.equal(r.json.hookSpecificOutput.hookEventName, "SessionStart");
  assert.match(r.json.hookSpecificOutput.additionalContext, /2 project rules active/);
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
