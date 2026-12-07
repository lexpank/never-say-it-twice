// Real payloads recorded from a live `claude -p` session (Claude Code 2.1.339, default permission mode),
// scrubbed (ids and paths are placeholders), run through the hooks in a project whose path has spaces and a quote.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpDir } from "./helpers/tmp.ts";
import { runHook, PLUGIN_ROOT } from "./helpers/run.ts";

const dir = join(import.meta.dirname, "fixtures", "payloads");
const fixture = (name: string, project: string) => JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8").replaceAll("__PROJECT__", project.replaceAll('"', '\\"')));
const project = () => {
  const p = join(tmpDir("nsit-pay-"), `my proj it's "q"`);
  mkdirSync(join(p, ".git"), { recursive: true });
  return p;
};
const hooks = JSON.parse(readFileSync(join(PLUGIN_ROOT, "hooks", "hooks.json"), "utf8")).hooks;

const cases: [string, string][] = [
  ["SessionStart", "session-start"],
  ["UserPromptSubmit", "user-prompt-submit"],
  ["PreToolUse.bash", "pre-tool-use"],
  ["PreToolUse.mcp", "pre-tool-use"],
  ["PostToolUse.bash", "post-tool-use"],
  ["PostToolUse.mcp", "post-tool-use"],
  ["PostToolUseFailure.bash", "post-tool-use-failure"],
  ["Stop", "stop"],
];

for (const [name, event] of cases) {
  test(`real ${name} payload: exits 0 with empty or valid JSON output`, () => {
    const p = project();
    const r = runHook(event, fixture(name, p), p);
    assert.equal(r.code, 0, r.stderr);
    assert.notEqual(r.json, undefined, `stdout is not JSON: ${r.stdout}`);
    assert.equal(r.stderr, "");
  });
}

test("real SessionStart payload: the briefing names the memory tools", () => {
  const p = project();
  const r = runHook("session-start", fixture("SessionStart", p), p);
  assert.match(r.json.hookSpecificOutput.additionalContext, /memory__remember/);
});

test("the MCP tool names in real payloads match the hooks.json matchers", () => {
  for (const [name, ev] of [["PreToolUse.mcp", "PreToolUse"], ["PostToolUse.mcp", "PostToolUse"], ["PreToolUse.bash", "PreToolUse"], ["PostToolUseFailure.bash", "PostToolUseFailure"]] as const) {
    const tool = fixture(name, "/x").tool_name as string;
    const hit = (hooks[ev] as { matcher: string }[]).some((m) => new RegExp(m.matcher).test(tool));
    assert.ok(hit, `${ev} has a matcher for ${tool}`);
  }
});
