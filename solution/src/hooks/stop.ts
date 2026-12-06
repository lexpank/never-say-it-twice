// Stop (C5): if the user's message looked like a decision or correction and nothing was saved,
// ask Claude once to check. Silent on ordinary turns, and never loops.
import { context, type Handler } from "./io.ts";
import { readSession, updateSession } from "../state/session.ts";
import { tool } from "./names.ts";

export const stop: Handler = (payload, root) => {
  if (payload.stop_hook_active) return;
  const sid = payload.session_id ?? "unknown";
  const turn = readSession(root, sid).turn;
  if (!turn.signal || turn.captured) return;
  updateSession(root, sid, (s) => {
    s.turn = { signal: null, captured: false }; // at most once per turn
  });
  const quoted = turn.snippet ? ` ("${turn.snippet}")` : "";
  return context(
    "Stop",
    `never-say-it-twice: before finishing, check whether the user's last message${quoted} set a lasting rule, gave a correction or a reason worth keeping. If yes, call ${tool("remember")} (or ${tool("update_rule")} to add a reason to an existing rule). If not, just stop; no reply is needed.`,
  );
};
