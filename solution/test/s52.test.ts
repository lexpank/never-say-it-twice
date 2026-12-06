import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TOOLS, runTool } from "../src/mcp/tools.ts";
import { tempProject } from "./helpers/project.ts";
import { runHook } from "./helpers/run.ts";

const ADDED = "Use pnpm, not npm: npm breaks the workspace";
function proj() {
  const p = tempProject();
  mkdirSync(join(p, ".claude", "memory"), { recursive: true });
  writeFileSync(join(p, "CLAUDE.md"), `- ${ADDED}\n- Be kind.\n`);
  const reply = runTool(TOOLS.find((t) => t.name === "remember")!, { text: "Use pnpm, not npm", commands: ["\\bnpm\\b"] }, p).content[0]!.text;
  return { p, reply };
}
const ctx = (r: { json: any }) => (r.json?.hookSpecificOutput?.additionalContext ?? "") as string;

test("S5.2: a rule that repeats a CLAUDE.md line is kept as the record, briefed once (by CLAUDE.md), still enforced", () => {
  const { p, reply } = proj();
  assert.match(reply, /kept as the record/);
  assert.doesNotMatch(reply, /forget/);
  assert.doesNotMatch(ctx(runHook("session-start", { session_id: "s1", cwd: p, hook_event_name: "SessionStart", source: "startup" }, p)), /Use pnpm, not npm/);
  const pre = runHook("pre-tool-use", { session_id: "s1", cwd: p, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "npm install" } }, p);
  assert.match(JSON.stringify(pre.json), /Use pnpm, not npm/);
  const tidy = runTool(TOOLS.find((t) => t.name === "curate")!, {}, p).content[0]!.text;
  assert.doesNotMatch(tidy, /forget/);
});

test("S5.2: an Edit that replaces a CLAUDE.md line points at remember, unless remember ran this turn", () => {
  const p = tempProject();
  mkdirSync(join(p, ".claude", "memory"), { recursive: true });
  writeFileSync(join(p, "CLAUDE.md"), "- Use pnpm.\n");
  const env = { CLAUDE_PLUGIN_DATA: mkdtempSync(join(tmpdir(), "nsit-data-")) };
  const edit = { session_id: "s1", cwd: p, hook_event_name: "PostToolUse", tool_name: "Edit", tool_input: { file_path: join(p, "CLAUDE.md"), old_string: "- Use npm for installs.", new_string: "- Use pnpm." }, tool_response: {} };
  assert.match(ctx(runHook("post-tool-use", edit, p, env)), /also call remember/);
  runHook("post-tool-use", { session_id: "s1", cwd: p, hook_event_name: "PostToolUse", tool_name: "mcp__plugin_never-say-it-twice_memory__remember", tool_input: {}, tool_response: "remembered [r_abcd2345] Use pnpm · whole project" }, p, env);
  assert.doesNotMatch(ctx(runHook("post-tool-use", edit, p, env)), /also call remember/);
});
