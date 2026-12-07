// S17: an exception or a policy change needs the user's click; a pass covers one action, for 5 minutes, used up atomically.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mutate } from "../src/store/store.ts";
import { rule, tempProject } from "./helpers/project.ts";
import { tmpDir } from "./helpers/tmp.ts";
import { RUN_SH, pluginEnv, runHook } from "./helpers/run.ts";

const OWN = "mcp__plugin_never-say-it-twice_memory__";
const SID = "s17";

function setup() {
  const root = tempProject();
  const data = tmpDir("nsit-data-");
  mutate(root, (rules) => ({ rules: [...rules, rule({ id: "r_pnpm", text: "Use pnpm, not npm", scope: { commands: ["\\bnpm\\b"] }, enforce: { mode: "block" } })], value: 0 }));
  let n = 0;
  const payload = (event: string, p: Record<string, unknown>) => ({ session_id: SID, cwd: root, hook_event_name: event, ...p });
  const run = (event: string, p: Record<string, unknown>) => runHook(event, payload(event, p), root, { CLAUDE_PLUGIN_DATA: data });
  const decision = (command: string) => run("pre-tool-use", { tool_use_id: `b${++n}`, tool_name: "Bash", tool_input: { command } }).json?.hookSpecificOutput?.permissionDecision as string | undefined;
  /** The user's click: PreToolUse asks, PostToolUse (same tool_use_id) follows only when approved. */
  const allowOnce = (approved = true) => {
    const e = { tool_use_id: `a${++n}`, tool_name: `${OWN}allow_once`, tool_input: { rule_id: "r_pnpm", reason: "the user said so" } };
    const pre = run("pre-tool-use", e).json?.hookSpecificOutput;
    if (approved && pre?.permissionDecision === "ask") run("post-tool-use", { ...e, tool_response: { content: [{ type: "text", text: "One pass for [r_pnpm] x: go" }] } });
    return pre;
  };
  const sessionFile = join(data, "sessions", `${SID}.json`);
  const edit = (f: (s: any) => void) => {
    const s = JSON.parse(readFileSync(sessionFile, "utf8"));
    f(s);
    writeFileSync(sessionFile, JSON.stringify(s));
  };
  return { root, data, payload, run, decision, allowOnce, sessionFile, edit, n: () => ++n };
}

test("S17 no recent denial: allow_once is refused, and no pass comes of it", () => {
  const { decision, allowOnce } = setup();
  const pre = allowOnce();
  assert.equal(pre.permissionDecision, "deny");
  assert.match(pre.permissionDecisionReason, /nothing to allow: run the blocked action first/);
  assert.equal(decision("npm install lodash"), "deny");
});

test("S17 declined approval: ask, no PostToolUse, the action is still denied", () => {
  const { decision, allowOnce } = setup();
  assert.equal(decision("npm install lodash"), "deny");
  const pre = allowOnce(false);
  assert.equal(pre.permissionDecision, "ask");
  assert.match(pre.permissionDecisionReason, /Allow ONCE: `npm install lodash` despite rule r_pnpm "Use pnpm, not npm" \(expires in 5 min\)/);
  assert.equal(decision("npm install lodash"), "deny");
});

test("S17 approved: the exact action passes once, then is denied again", () => {
  const { decision, allowOnce } = setup();
  assert.equal(decision("npm install lodash"), "deny");
  assert.equal(allowOnce().permissionDecision, "ask");
  assert.equal(decision("npm  install   lodash"), undefined, "whitespace is squashed");
  assert.equal(decision("npm install lodash"), "deny");
});

test("S17 a different action under the same rule is denied and keeps the pass", () => {
  const { decision, allowOnce } = setup();
  assert.equal(decision("npm install a"), "deny");
  allowOnce();
  assert.equal(decision("npm install b"), "deny");
  assert.equal(decision("npm install a"), undefined);
});

test("S17 an expired pass is denied", () => {
  const { decision, allowOnce, edit } = setup();
  decision("npm install a");
  allowOnce();
  edit((s) => void (s.grants.r_pnpm.expires = Date.now() - 1));
  assert.equal(decision("npm install a"), "deny");
});

test("S17 a denial older than the lifetime gives nothing to allow", () => {
  const { decision, allowOnce, edit } = setup();
  decision("npm install a");
  edit((s) => void (s.denials.r_pnpm.at = Date.now() - 6 * 60_000));
  assert.equal(allowOnce().permissionDecision, "deny");
});

test("S17 a PostToolUse with another tool_use_id gives no pass", () => {
  const { decision, run } = setup();
  decision("npm install a");
  run("pre-tool-use", { tool_use_id: "x1", tool_name: `${OWN}allow_once`, tool_input: { rule_id: "r_pnpm", reason: "ok" } });
  run("post-tool-use", { tool_use_id: "x2", tool_name: `${OWN}allow_once`, tool_input: { rule_id: "r_pnpm", reason: "ok" }, tool_response: "One pass for [r_pnpm] x" });
  assert.equal(decision("npm install a"), "deny");
});

test("S17 lock held past the wait: denied, the pass is not used up", () => {
  const { decision, allowOnce, sessionFile } = setup();
  decision("npm install a");
  allowOnce();
  writeFileSync(`${sessionFile}.lock`, "someone else"); // a fresh lock another process holds
  try {
    assert.equal(decision("npm install a"), "deny");
  } finally {
    unlinkSync(`${sessionFile}.lock`);
  }
  assert.equal(existsSync(`${sessionFile}.lock`), false);
  assert.equal(decision("npm install a"), undefined, "the pass survived the failed attempt");
});

test("S17 two parallel attempts against one pass: exactly one passes", async () => {
  const { root, data, payload, decision, allowOnce } = setup();
  decision("npm install a");
  allowOnce();
  const attempt = (id: string) =>
    new Promise<string | undefined>((resolve) => {
      const c = spawn(RUN_SH, ["hook", "pre-tool-use"], { env: pluginEnv(root, { CLAUDE_PLUGIN_DATA: data }), stdio: ["pipe", "pipe", "ignore"] });
      let out = "";
      c.stdout.on("data", (d) => (out += d));
      c.on("close", () => resolve(out.trim() ? JSON.parse(out).hookSpecificOutput?.permissionDecision : undefined));
      c.stdin.end(JSON.stringify(payload("PreToolUse", { tool_use_id: id, tool_name: "Bash", tool_input: { command: "npm install a" } })));
    });
  const got = await Promise.all([attempt("p1"), attempt("p2")]);
  assert.equal(got.filter((d) => d === undefined).length, 1, JSON.stringify(got));
  assert.equal(got.filter((d) => d === "deny").length, 1, JSON.stringify(got));
});
