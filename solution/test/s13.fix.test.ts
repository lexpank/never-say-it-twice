// S13.1: fixes for the S13 review findings (L1-L14).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { load, mutate } from "../src/store/store.ts";
import { decayProbation } from "../src/enforce/saves.ts";
import { readStats } from "../src/state/stats.ts";
import { updateSession } from "../src/state/session.ts";
import { TOOLS, runTool } from "../src/mcp/tools.ts";
import { rule, tempProject } from "./helpers/project.ts";
import { session } from "./helpers/session.ts";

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
  assert.equal(cmd("git commit -m y").pre.json, null, "the note comes once");
  assert.match(cmd("npm i").pre.json.hookSpecificOutput.additionalContext, /Use pnpm/);
  turn();
  assert.match(cmd("npm i").post!.json.systemMessage, /⚠ broke a rule: Use pnpm/);
  delete process.env.CLAUDE_PLUGIN_DATA;
});
