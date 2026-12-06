// A hook-level session: one project, one data folder, one session id; calls go through scripts/run.sh.
import { tempProject } from "./project.ts";
import { tmpDir } from "./tmp.ts";
import { runHook } from "./run.ts";

export function session(sid = "s1") {
  const root = tempProject();
  const data = tmpDir("nsit-data-");
  let n = 0;
  const run = (event: string, payload: Record<string, unknown>) => runHook(event, { session_id: sid, cwd: root, ...payload }, root, { CLAUDE_PLUGIN_DATA: data });
  const turn = (prompt = "go on") => run("user-prompt-submit", { prompt });
  const pre = (tool_name: string, tool_input: Record<string, unknown>, extra: Record<string, unknown> = {}) => run("pre-tool-use", { hook_event_name: "PreToolUse", tool_name, tool_input, ...extra });
  const post = (tool_name: string, tool_input: Record<string, unknown>, extra: Record<string, unknown> = {}) => run("post-tool-use", { hook_event_name: "PostToolUse", tool_name, tool_input, tool_response: { stdout: "ok" }, ...extra });
  /** One call: its PreToolUse, and its PostToolUse unless it was denied. */
  const act = (tool_name: string, tool_input: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
    const e = { tool_use_id: `toolu_${++n}`, ...extra };
    const p = pre(tool_name, tool_input, e);
    return { pre: p, post: p.json?.hookSpecificOutput?.permissionDecision === "deny" ? undefined : post(tool_name, tool_input, e) };
  };
  const cmd = (command: string, extra: Record<string, unknown> = {}) => act("Bash", { command }, extra);
  return { root, data, run, turn, pre, post, act, cmd };
}
