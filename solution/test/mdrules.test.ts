import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mdRules } from "../src/enforce/mdrules.ts";
import { hits } from "../src/enforce/match.ts";
import { load } from "../src/store/store.ts";
import { allBytes, tempProject } from "./helpers/project.ts";
import { fakeSecrets } from "./helpers/fake-secrets.ts";
import { runHook } from "./helpers/run.ts";

const project = (md: string) => {
  const root = tempProject();
  writeFileSync(join(root, "CLAUDE.md"), md);
  return root;
};

test("S9 T3 derivation: only a forbidden form becomes a rule", () => {
  const scopes = (md: string) => mdRules(project(md), []).map((r) => r.scope);
  assert.deepEqual(scopes("- Use pnpm, never npm\n"), [{ commands: ["(?<![\\w-])npm(?![\\w-])"] }]);
  assert.deepEqual(scopes("- Don't edit `src/generated/`\n"), [{ paths: ["src/generated", "src/generated/**"] }]);
  assert.deepEqual(scopes("- Always run tests\n"), []);
  const [r] = mdRules(project("- Never run `git push --force`\n"), []);
  assert.deepEqual(r!.scope, { commands: ["git push --force(?![\\w-])"] });
  assert.ok(hits(r!, { tool: "Bash", command: "git push --force origin main" }));
  assert.match(r!.id, /^md_[0-9a-f]{8}$/);
  assert.match(r!.why!, /CLAUDE\.md:1/);
});

test("S9 T3 a stored rule with the same id or text hides the virtual one", () => {
  const root = project("- Use pnpm, never npm\n");
  const [v] = mdRules(root, []);
  assert.equal(mdRules(root, [{ ...v! }]).length, 0);
  assert.equal(mdRules(root, [{ ...v!, id: "r_x" }]).length, 0);
});

test("S9 T3 hooks: a CLAUDE.md line is counted, escalates to a stored block, then denies", () => {
  const root = project("- Never use npm; use pnpm.\n");
  const data = mkdtempSync(join(tmpdir(), "nsit-data-"));
  let n = 0;
  const run = (event: string, payload: Record<string, unknown>) => runHook(event, { session_id: "m1", cwd: root, ...payload }, root, { CLAUDE_PLUGIN_DATA: data });
  const npm = () => {
    const e = { tool_use_id: `t${++n}`, tool_name: "Bash", tool_input: { command: "npm install" } };
    const pre = run("pre-tool-use", { hook_event_name: "PreToolUse", ...e });
    const denied = pre.json?.hookSpecificOutput?.permissionDecision === "deny";
    return { pre, post: denied ? undefined : run("post-tool-use", { hook_event_name: "PostToolUse", tool_response: { stdout: "ok" }, ...e }) };
  };
  run("user-prompt-submit", { prompt: "go" });
  assert.match(npm().post!.json.systemMessage, /⚠ broke a rule.*\(1×\)/);
  assert.equal(existsSync(join(root, ".claude/memory/rules.json")), false);
  run("user-prompt-submit", { prompt: "again" });
  assert.match(npm().post!.json.systemMessage, /⛔ now blocking: .*\(broken 2×; from CLAUDE\.md:1; if this reading is wrong: \/forget md_[0-9a-f]{8}\)/);
  const rules = load(root).rules;
  assert.equal(rules.length, 1);
  assert.match(rules[0]!.id, /^md_/);
  assert.equal(rules[0]!.enforce?.mode, "block");
  run("user-prompt-submit", { prompt: "once more" });
  const last = npm();
  assert.equal(last.pre.json.hookSpecificOutput.permissionDecision, "deny");
  assert.match(last.pre.json.hookSpecificOutput.permissionDecisionReason, /CLAUDE\.md:1/);
  assert.match(last.pre.json.hookSpecificOutput.permissionDecisionReason, /\(from CLAUDE\.md:1\)$/);
});

test("S9 T3 a secret in a CLAUDE.md line never reaches rules.json", () => {
  const key = fakeSecrets()[2]!.value;
  const root = project(`- Never use npm with the token ${key}\n`);
  const data = mkdtempSync(join(tmpdir(), "nsit-data-"));
  let n = 0;
  const run = (event: string, payload: Record<string, unknown>) => runHook(event, { session_id: "m2", cwd: root, ...payload }, root, { CLAUDE_PLUGIN_DATA: data });
  for (const prompt of ["a", "b", "c"]) {
    run("user-prompt-submit", { prompt });
    const e = { tool_use_id: `t${++n}`, tool_name: "Bash", tool_input: { command: "npm i" } };
    if (run("pre-tool-use", { hook_event_name: "PreToolUse", ...e }).json?.hookSpecificOutput?.permissionDecision !== "deny") run("post-tool-use", { hook_event_name: "PostToolUse", tool_response: { stdout: "ok" }, ...e });
  }
  assert.equal(load(root).rules.length, 1);
  assert.ok(!allBytes(join(root, ".claude")).includes(key));
});
