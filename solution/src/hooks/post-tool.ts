// PostToolUse on our own tools (C3): show the user what was remembered, stamp the session, note the capture.
import type { Handler } from "./io.ts";
import { isOwnTool, TOOL_PREFIX } from "./names.ts";
import { mutate } from "../store/store.ts";
import { updateSession } from "../state/session.ts";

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

export const postToolUse: Handler = (payload, root) => {
  if (!isOwnTool(payload.tool_name)) return;
  const toolName = payload.tool_name.slice(TOOL_PREFIX.length);
  const out = responseText(payload.tool_response);
  const first = out.split("\n")[0] ?? "";
  const sid = payload.session_id ?? "unknown";

  const saved = /^(remembered|already remembered, updated|updated) \[(r_[a-z2-9]+)\] (.*)$/.exec(first);
  if (saved && (toolName === "remember" || toolName === "update_rule")) {
    const [, verb, id, rest] = saved;
    if (verb === "remembered" && payload.session_id) {
      try {
        mutate(root, (rules) => {
          const r = rules.find((x) => x.id === id);
          if (r && !r.session) r.session = payload.session_id;
          return { rules, value: null };
        });
      } catch {
        /* stamping the session is a nicety */
      }
    }
    updateSession(root, sid, (s) => {
      s.turn.captured = true;
    });
    const noWhy = /No reason recorded/.test(out) ? " (no reason given; reply with one to add it)" : "";
    const icon = verb === "remembered" ? "📌 remembered" : "✏️ updated";
    return { systemMessage: `${icon}: ${rest}${noWhy}` };
  }

  const forgot = /^forgot \[(r_[a-z2-9]+)\] (.*)$/.exec(first);
  if (forgot && toolName === "forget") {
    updateSession(root, sid, (s) => {
      s.turn.captured = true;
    });
    return { systemMessage: `🗑 forgot: ${forgot[2]}` };
  }
  return;
};
