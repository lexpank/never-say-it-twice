// PostToolUse on our own tools (C3), and on Bash (bash.ts): show the user what was remembered, stamp the session, note the capture.
import type { Handler } from "./io.ts";
import { isOwnTool, TOOL_PREFIX } from "./names.ts";
import { updateStats } from "../state/stats.ts";
import { updateSession } from "../state/session.ts";
import { bashDone } from "./bash.ts";

/** The text of an MCP tool response, whatever shape Claude Code hands it to us in. */
export function responseText(resp: unknown): string {
  if (typeof resp === "string") return resp;
  if (Array.isArray(resp)) return resp.map(responseText).join("\n");
  if (resp && typeof resp === "object") {
    const o = resp as Record<string, unknown>;
    if (typeof o.text === "string") return o.text;
    if (o.content !== undefined) return responseText(o.content);
    if (o.result !== undefined) return responseText(o.result);
  }
  return "";
}

/** The turn saved something, so the turn-end check can stay quiet. A failed write must not hide the user's message. */
function markCaptured(root: string, sid: string): void {
  try {
    updateSession(root, sid, (s) => {
      s.turn.captured = true;
    });
  } catch {
    /* ignore */
  }
}

export const postToolUse: Handler = (payload, root) => {
  if (payload.tool_name === "Bash") return bashDone(payload, root);
  if (!isOwnTool(payload.tool_name)) return;
  const toolName = payload.tool_name.slice(TOOL_PREFIX.length);
  const out = responseText(payload.tool_response);
  const first = out.split("\n")[0] ?? "";
  const sid = payload.session_id ?? "unknown";

  const saved = /^(remembered|already remembered, updated|updated) \[(r_[a-z2-9]+)\] (.*)$/.exec(first);
  if (saved && (toolName === "remember" || toolName === "update_rule")) {
    const [, verb, id, rest] = saved;
    // Which session saved the rule goes in the per-machine state, not into the committed rules.json.
    if (verb === "remembered" && payload.session_id) {
      try {
        updateStats(root, (st) => {
          (st[id!] ??= { surfaced: 0 }).session = payload.session_id;
        });
      } catch {
        /* a nicety */
      }
    }
    markCaptured(root, sid);
    const noWhy = /No reason recorded/.test(out) ? " (no reason given; reply with one to add it)" : "";
    const icon = verb === "remembered" ? "📌 remembered" : "✏️ updated";
    const fromFailure = (payload.tool_input as Record<string, unknown> | undefined)?.source === "failure" ? " (learned from a failure)" : "";
    return { systemMessage: `${icon}: ${rest}${noWhy}${fromFailure}` };
  }

  const forgot = /^forgot \[(r_[a-z2-9]+)\] (.*)$/.exec(first);
  if (forgot && toolName === "forget") {
    markCaptured(root, sid);
    return { systemMessage: `🗑 forgot: ${forgot[2]}` };
  }
  return;
};
