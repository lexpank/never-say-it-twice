// PostToolUse on our own tools (C3), and on Bash (bash.ts): show the user what was remembered, stamp the session, note the capture.
import { context, type Handler, type HookOutput } from "./io.ts";
import { isOwnTool, TOOL_PREFIX } from "./names.ts";
import { updateStats } from "../state/stats.ts";
import { updateSession } from "../state/session.ts";
import { bashDone } from "./bash.ts";
import { afterEdit } from "../curate/report.ts";
import { commandFilter, report, staleBlock, sweep } from "../lifecycle/sweep.ts";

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

/** A command that moves files or changes branches: re-check the rules that point at what it touched. */
function afterMove(payload: Parameters<Handler>[0], root: string): { context: string; user: string } | undefined {
  const cmd = (payload.tool_input as Record<string, unknown> | undefined)?.command;
  const f = typeof cmd === "string" ? commandFilter(cmd, root) : undefined;
  if (!f) return;
  try {
    const { changes } = sweep(root, f);
    if (!changes.length) return;
    const rep = report(changes);
    const stale = staleBlock(changes.filter((c) => c.to === "stale"));
    return { context: [...rep.claude, stale].filter(Boolean).join("\n"), user: rep.user.join("\n") };
  } catch {
    return; // a failed sweep must not hide the command's own result
  }
}

/** One PostToolUse answer from several checks: contexts and user messages are joined, so no check hides another. */
export function mergeOutputs(event: string, ...outs: (HookOutput | void)[]): HookOutput | void {
  const got = outs.filter((o): o is HookOutput => !!o);
  if (got.length < 2) return got[0];
  const ctx = got.map((o) => (o.hookSpecificOutput as { additionalContext?: string } | undefined)?.additionalContext).filter(Boolean).join("\n");
  const user = got.map((o) => o.systemMessage).filter(Boolean).join("\n");
  return { ...Object.assign({}, ...got), ...(ctx ? context(event, ctx) : {}), ...(user ? { systemMessage: user } : {}) };
}

/** The Bash hook's own answer plus the sweep's, under the one event (a failed command can have moved files too). */
export function withSweep(done: HookOutput | void, payload: Parameters<Handler>[0], root: string, event: string): HookOutput | void {
  const moved = afterMove(payload, root);
  return mergeOutputs(event, done, moved && { ...(moved.context ? context(event, moved.context) : {}), ...(moved.user ? { systemMessage: moved.user } : {}) });
}

export const postToolUse: Handler = (payload, root) => {
  if (payload.tool_name === "Bash") {
    return withSweep(bashDone(payload, root) as HookOutput | void, payload, root, "PostToolUse");
  }
  if (payload.tool_name === "Edit" || payload.tool_name === "Write" || payload.tool_name === "MultiEdit") {
    try {
      return mergeOutputs("PostToolUse", afterEdit(root, (payload.tool_input ?? {}) as Record<string, unknown>));
    } catch {
      return; // a re-check must not hide the edit's own result
    }
  }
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
