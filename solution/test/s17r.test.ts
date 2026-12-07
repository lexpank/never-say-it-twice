// S17.1: review fixes R1-R6.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mutate, load } from "../src/store/store.ts";
import { TOOLS, runTool } from "../src/mcp/tools.ts";
import { rule, tempProject } from "./helpers/project.ts";
import { tmpDir } from "./helpers/tmp.ts";
import { runHook } from "./helpers/run.ts";

const OWN = "mcp__plugin_never-say-it-twice_memory__";
const call = (name: string, args: Record<string, unknown>, root: string) => {
  const r = runTool(TOOLS.find((t) => t.name === name)!, args, root);
  return { text: r.content[0]!.text, isError: !!r.isError };
};
function setup(extra: Record<string, unknown>[] = []) {
  const root = tempProject();
  const data = tmpDir("nsit-data-");
  mutate(root, (rules) => ({ rules: [...rules, rule({ id: "r_pnpm", text: "Use pnpm, not npm", scope: { commands: ["\\bnpm\\b"] }, enforce: { mode: "block" } }), ...extra.map((e) => rule(e as never))], value: 0 }));
  let n = 0;
  const run = (event: string, p: Record<string, unknown>) => runHook(event, { session_id: "s171", cwd: root, hook_event_name: event, tool_use_id: `u${++n}`, ...p }, root, { CLAUDE_PLUGIN_DATA: data });
  const pre = (tool_name: string, tool_input: Record<string, unknown>) => run("pre-tool-use", { tool_name, tool_input }).json?.hookSpecificOutput;
  return { root, data, run, pre, n: () => ++n };
}

test("S17.1 R1 remember cannot lower, supersede or replace a blocking rule or an md_ override", () => {
  const { root, pre } = setup([{ id: "md_ab12cd34", text: "Keep it small", enforce: { mode: "remind" }, source: { file: "CLAUDE.md", line: 1, hash: "a".repeat(40) } }]);
  const lower = call("remember", { text: "Use pnpm, not npm", commands: ["\\bnpm\\b"], enforce: { mode: "remind" } }, root);
  assert.equal(lower.isError, true);
  assert.match(lower.text, /r_pnpm.*update_rule or forget/);
  for (const id of ["r_pnpm", "md_ab12cd34"]) {
    const r = call("remember", { text: `Something else ${id}`, replaces: [id] }, root);
    assert.equal(r.isError, true, r.text);
  }
  const rs = load(root).rules;
  assert.equal(rs.find((r) => r.id === "r_pnpm")!.enforce!.mode, "block");
  assert.equal(rs.find((r) => r.id === "r_pnpm")!.status, "active");
  assert.equal(rs.length, 2, "nothing stored");
  // the same text again, not lowering, still merges
  assert.equal(call("remember", { text: "Use pnpm, not npm", why: "faster" }, root).isError, false);
  // replacing a live rule asks in PreToolUse, even though remember is auto-approved
  assert.equal(pre(`${OWN}remember`, { text: "x", replaces: ["r_pnpm"] }).permissionDecision, "ask");
  assert.equal(pre(`${OWN}remember`, { text: "x", replaces: ["r_nope"] }).permissionDecision, "allow");
  assert.equal(pre(`${OWN}remember`, { text: "x" }).permissionDecision, "allow");
});
